# Notifications and activity

> Get a push alert on your phone when the lead agent needs you, silence it when you want, and look back at what you missed.

## What it is

The server can push an alert to your phone when the **lead agent** of a [session](Home.md#session) needs you. The push goes through Apple's and Google's push service, so the phone shows it even when the browser is closed.

Only the [lead agent](Home.md#agent-lead-and-worker) alerts. A lead [pane](Home.md#pane) is an agent pane whose herdr agent name is empty or exactly `lead`. A team has many workers and they finish all the time, so alerts for all of them would be spam.

There are two alerts: **Needs your input** (`blocked`) and **Finished, waiting for you** (`finished`). The **Activity** feed is the memory of these alerts, with the ones that were held back.

![The settings panel on a phone with the four tabs Look, Alerts, Quota and Replies: the Alerts tab is open, with the alerts switch, the snooze buttons, the wait before alerting chips and the quiet hours row](../screenshots/phone-settings.png)

## How to use it

**Switch alerts on (per device)**

1. Open the app on the phone. On an iPhone it must be the Home Screen app (see [First login and the phone app](First-login-and-phone.md)).
2. Open **Settings > Alerts**, row **Alerts for the lead agent**, and tap **Alerts**. Allow the permission prompt.
3. The row now says "On" and shows **Send test notification**. Tap it: a real push goes to this device.
4. Tapping an alert opens the app at that session and [tab](Home.md#tab). See **Tap a push** below.

**Tap a push**

1. Tap the alert. The app opens on the pane of that agent: the pane is zoomed, and its **Reply** box is open right away.
2. A **blocked** agent gets the zoom only: the Reply box does not answer a permission prompt. Use **Take control** there.
3. The tap sends nothing. Only the ids of the session, the tab and the pane travel with it.
4. If the pane is gone or is a plain shell, nothing opens. If the session does not show up within 20 seconds, the tap is forgotten.

**Choose how long to wait before an alert**

1. On the same **Alerts** tab, row **Wait before alerting**, pick **Right away**, **1 min**, **2 min** (default), **5 min**, **10 min** or **15 min**.
2. This is one server setting for all your devices.

**Snooze alerts**

1. Row **Snooze alerts**, right under the alerts switch (the one you want quickly): tap **1 h** or **Until 07:00** (the next 07:00 in your own local time). **Cancel** ends it.
2. The status bar of **every** device shows "Alerts snoozed until 14:32".

**Set quiet hours**

1. On the same tab, row **Quiet hours**: turn the switch on and set **From** and **To**. The window can be at most **16 hours** long. The default is 22:00 to 07:00, off.
2. While it applies the status bar shows "Quiet hours now". A tap on either indicator opens **Settings > Alerts**.

**Read the Activity feed**

1. In the sidebar tap **activity** (a row that is always there, with a count of new items). The route is `#/activity`.
2. Rows are grouped by day, newest first, up to the last **200**. Each says what happened, in which session, and whether the alert went out or was held back.
3. Tap a **blocked** or **finished** row to open that session and tab. A **usage** row only says which limit was reached.
4. A **"New above"** divider marks what you had not seen in the feed on this device before this visit.

**Clear the Activity feed**

1. Open the Activity view (sidebar **activity**). While the feed has entries, a **clear all** chip sits at the right of the "Activity" heading.
2. Tap it. The chip changes to **tap again to clear all**. Tap it again within 4 seconds: every entry is deleted, on the server and on every device at once; their Activity views show the empty state, the chip goes away and the counts go to zero.
3. Waiting 4 seconds, tapping elsewhere or leaving the view cancels it. There is no undo. Nothing else changes: settings, snooze and push stay as they are. New events start the list again.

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
- **A tap carries only ids.** The link of a tapped alert holds the ids of the session, the tab and the pane, nothing else. The tap itself sends nothing: it only opens the pane.
- **Ignored sessions.** `alertIgnoreSessions` in `config.json` is a list of session-name prefixes that never alert (default `["webui-test-"]`; `[]` watches everything; at most 20 entries). An ignored session gets no push, no cooldown and no feed row. Usage alerts are not affected.
- **Logs.** `journalctl --user -u herdr-webui` shows the journal (the service log); see [Troubleshooting](Troubleshooting.md) if alerts do not arrive.
- **Revoking.** "Log out all browsers" deletes every stored push subscription. `rotate` plus a restart empties the store as well. A device whose endpoint died is removed on the next send that answers 404 or 410.

**Snooze and quiet hours**

- While alerts are quiet, **no push goes to any device**. A suppressed alert is **dropped, not queued**: a lead that finished during the night stays silent at 07:00. The feed still shows it.
- The time zone is the one of the **device that saved last** (a phone abroad moves the window with it).
- A snooze further than 7 days ahead is stored as "no snooze". "Log out all browsers" clears a standing snooze; quiet hours stay, because they are a setting.
- The **test notification** is never suppressed.
- A device clock that is much wrong can show "Not confirmed" for a snooze, or hide the indicator while the server still mutes.

## The Activity feed

- **What it lists.** The decisions of the alert paths: a lead that **needs input**, one that **finished**, and **usage alerts**. A row is either **pushed** (handed to the push service; it does not prove a device got it) or **held back: snooze** / **held back: quiet hours**.
- **No feed without push.** The alert paths exist only when push is configured; without it the Activity view says so.
- **Clearing** deletes the whole log (the file is emptied, not only hidden). Any logged-in browser can do it, and each clear writes one audit line without any entry text. A clear of an already empty log does nothing.
- A row of a session you deleted opens an empty state ("Session ... was not found"), never a loop.
- **What a stolen login can read:** the last 200 events of any age (session names, when your agents finished, your snooze and quiet-hours schedule). The pushes themselves never reach a thief. The remedy is **Log out all browsers**, then change the token.
- **Fake `view` reports can keep rows out:** a client that claims "the owner is looking at that tab" suppresses that alert and its row.

## The app icon badge

- The Home Screen icon shows how many events happened since you last had the app open. Opening the app clears it. Held-back events count too.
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
- Two cursors per device live in the browser's IndexedDB (`hw-activity`): `badgeSeq` (what the app had seen when last open) and `feedSeq` (what you saw in the feed). That is why opening the app clears the icon while the feed still shows what was new.

## See also

- [Usage and quota](Usage-and-quota.md)
- [Replying to agents](Replying-to-agents.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Configuration reference](Configuration-reference.md)
