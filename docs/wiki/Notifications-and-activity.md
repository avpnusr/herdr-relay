# Notifications and activity

> Get a push alert on your phone when the lead agent needs you, silence it when you want, and look back at what you missed.

## What it is

The server can push an alert to your phone when the **lead agent** of a [session](Home.md#session) needs you. The push goes through Apple's and Google's push service, so the phone shows it even when the browser is closed.

Only the [lead agent](Home.md#agent-lead-and-worker) alerts for its own state. A lead [pane](Home.md#pane) is an agent pane whose herdr agent name is empty or exactly `lead`. A team has many workers and they finish all the time, so alerts for all of them would be spam. The two opt-in alerts below look at the recorded question and result state of the session instead.

There are two alerts: **Needs your input** (`blocked`) and **Finished, waiting for you** (`finished`). Two more can be switched on: **The lead has a question for you** (`asked`) and **A result is ready for your approval** (`result`), both **off by default** (see **The two opt-in alerts** below). Every **Needs your input**, **Finished** and **usage** alert, and every one that was held back, is written to a small **activity log**. The log is not a screen of its own any more: its alerts show as markers on the lead's row of the [Activity](Work-timeline.md) page (the work timeline).

The alerts themselves are switched on in the settings panel: on a phone it is a sheet with the seven tabs **Appearance**, **Alerts**, **Quota**, **Replies**, **Providers & models**, **Integrations** and **System health**, and the **Alerts** tab holds the switch for the lead agent and the two opt-in switches **Alert when the lead asks a question** and **Alert when a result needs approval** (both right after **Snooze alerts**).

![The settings panel on a phone with the tabs Appearance, Alerts, Quota, Replies, Providers & models, Integrations and System health: the Alerts tab is open, with the row Alerts for the lead agent, the snooze buttons, the two opt-in alert rows "Alert when the lead asks a question" and "Alert when a result needs approval" (both Off), the wait before alerting chips, the quiet hours row and the what happens next preview](../screenshots/phone-settings.png)

## How to use it

**Switch alerts on (per device)**

1. Open the app on the phone. On an iPhone it must be the Home Screen app (see [First login and the phone app](First-login-and-phone.md)).
2. Open **Settings > Alerts**, row **Alerts for the lead agent**, and tap **Alerts**. Allow the permission prompt.
3. The row now says "On" and shows **Send test notification**. Tap it: a real push goes to this device.
4. Tapping a lead alert opens the app at that session's [Team room](Team-room.md). See **Tap a push** below.

**Turn on the question and result alerts (opt-in, off by default)**

1. Open **Settings > Alerts**. Two settings there, right after **Snooze alerts**, turn on the opt-in alerts; both are **off by default** and are server settings shared by every device. Each has a button reading **On** or **Off**:
   - **Alert when the lead asks a question** (button name **Question alert**) alerts your phone when the **lead asks you a question** (an open question from [Worker queue](Worker-queue.md#ask-the-owner), up to 72 hours). Its note reads "On all devices with alerts on. Held while snoozed or in quiet hours, then sent if the question is still open."
   - **Alert when a result needs approval** (button name **Approval alert**) alerts your phone when a **result needs your approval** (a result that is **Ready for your review**). Its note reads "On all devices with alerts on. Held while snoozed or in quiet hours, then sent if the result still waits."
2. Push alerts must be switched on for the device above; these two settings only decide whether such an alert is sent at all.
3. While a switch is off nothing is sent for it, and items that appear while it is off count as already seen: switching it on later does not replay old questions or old results.

**Tap a push**

1. Tap the alert. A lead alert opens the [Team room](Team-room.md) of that session with the agent's reply field focused (on a phone: the full-screen agent drawer on its Conversation tab, with the message field focused).
2. A **blocked** agent gets its drawer only, with no message field: a reply would answer a permission prompt blind. Use **Open live terminal** and **Take control** there.
3. A **question** alert opens the decision inbox of that session (`#/s/<session>/room/decisions`; see [Team room](Team-room.md)). A **result** alert opens the oldest waiting result in [Deliverables](Deliverables.md) (`#/s/<session>/deliverables/<id>`).
4. A **usage** alert opens **Usage & budget** at that provider's card (**Claude** or **Ollama**). A **monthly limit** alert (80 % or reached) opens that session's row under **Monthly limits** (or the **Monthly limits** heading when the row is not there). The target is dropped from the address after landing, so a second tap on the same alert lands again.
5. The tap sends nothing. The link holds only the ids of the session, the tab and the pane, or (for the newer alerts) the fixed page, the provider, or an 8-character result id.
6. If the pane is gone or is a plain shell, nothing opens. If the session does not show up within 20 seconds, the tap is forgotten.

**Choose how long to wait before an alert**

1. On the same **Alerts** tab, row **Wait before alerting**, pick **Right away**, **1 min**, **2 min** (default), **5 min**, **10 min** or **15 min**.
2. This is one server setting for all your devices.
3. Row **What happens next** shows two lines for right now: **Lead is blocked on an approval now** and **Lead finishes now and no worker is working**, each followed by what the server would do. They come from the snooze, quiet hours and wait chosen above: each line says **an alert right away**, **an alert after N min**, **no alert, alerts are snoozed** or **no alert, that is inside quiet hours** (snooze and quiet hours are judged at the time the alert would be sent). This preview covers the blocked and finished alerts; the two opt-in question and result alerts are not shown there. If alerts are not on for this device it says so above them. The note below says nothing is sent while you are looking at that tab, or right after the same alert.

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

**The two opt-in alerts**

- **Asked (the lead has a question for you).** An open question of the lead alerts once, even while workers are still working. The text is fixed: "The lead has a question for you". A re-ask of the same open question (same task and text) does not alert again. It stays open by the 72-hour rule of [Worker queue](Worker-queue.md#ask-the-owner).
- **Result needs your approval.** A result whose state is **Ready for your review** alerts once; **In review** and **Changes requested** do not. The text is fixed: "A result is ready for your approval". A late file copy while the same result still waits does not alert again; a rework — or a late file that brings an approved result back to **Ready for your review** — does. With several results waiting, the tap opens the one that has waited longest.
- **One push covers a batch.** Several pending items of one kind in one session make one push, then there is a 30 second cooldown per session and kind. Items stay pending during the cooldown or when the shared push budget is empty, and the next check tries again. If you are viewing the room's lead tab when an item appears, it is marked as seen and no push is sent.
- **Held during snooze and quiet hours.** Unlike **Needs your input** and **Finished**, these two alerts are **held, not dropped**: one push goes out when snooze or quiet hours end, if the question or result is still open or waiting.
- **After a start or restart** the first sight of a session treats items older than **2 minutes** as a silent baseline; younger ones alert. A restart can repeat one alert, and the same notification tag replaces it.
- **12 hours lifetime.** These two alerts stay valid for 12 hours at the push service, so a phone that was off overnight still receives them; the other alerts live 1 hour.
- **No second buzz for the same finish.** When a question alert has gone out for a question asked at most 60 seconds before the lead stopped, the **Finished** alert for that stop is dropped (`why: "asked"`). A later finish still alerts.
- `alertIgnoreSessions` applies, and container sessions are skipped by this work-tick check.

**Requirements and setup**

- **HTTPS** is required. Push does not work over plain `http://`.
- **iOS 16.4 or newer**, and the app **added to the Home Screen** and opened from there. A Safari tab cannot receive pushes; the row says "Add herdr to your Home Screen first, then open it from there."
- **The app never re-subscribes by itself.** If alerts stop (iOS can delete subscriptions silently) the row shows "Off" and one tap fixes it. That is deliberate: an automatic re-subscribe would undo a "log out all browsers" or a removed device.
- If the row says "Push is not set up on the server", the server needs an `https:` entry in `allowedOrigins` or a `pushSubject`. If it says "Notifications are blocked for herdr", allow them in the system or browser settings.
- `pushSubject` is the contact address in the push signature; it goes to Apple and Google. The default is the first `https:` entry of `allowedOrigins`, never your personal mail address. If Apple rejects an `https:` subject (`BadJwtToken`), set it to a `mailto:` address.

**Privacy**

- The text is fixed ("Needs your input", "Finished, waiting for you", "The lead has a question for you", "A result is ready for your approval", "An assistant is waiting for your approval.", the usage and monthly limit texts); the title is the session name for the blocked, finished, question and result alerts and `herdr` for the usage, monthly-limit, assistant and test alerts, and nothing else is sent: no terminal text, no prompt, no pane title, no directory, no question or result text; the assistant alert has no session name and no ids, is sent at most once every 5 minutes while Integrations is on, is suppressed by snooze and quiet hours, is not a row in the activity log, and a tap opens Integrations behind the login. Push keys and endpoints never reach the [journal](Home.md#journal).
- **A tap carries only ids.** The link of a lead alert holds the ids of the session, the tab and the pane; a question alert opens the fixed decision inbox of the session, a result alert names the session and an 8-character result id, and a usage or monthly limit alert names the provider or the session on the Usage & budget page. The tap itself sends nothing: it only opens the page.
- **Ignored sessions.** `alertIgnoreSessions` in `config.json` is a list of session-name prefixes that never alert (default `["webui-test-"]`; `[]` watches everything; at most 20 entries). An ignored session gets no push, no cooldown and no log row. Usage alerts are not affected.
- **Logs.** `journalctl --user -u herdr-webui` shows the journal (the service log); see [Troubleshooting](Troubleshooting.md) if alerts do not arrive.
- **Revoking.** "Log out all browsers" deletes every stored push subscription. `rotate` plus a restart empties the store as well. A device whose endpoint died is removed on the next send that answers 404 or 410.
- **Alerts end with the login.** A login lasts 30 days from the day you signed in; using the app does not extend it. When it ends (expired, logged out, or pushed out as the oldest of more than 50 logins), that device gets no more alerts, also if you never open the app on it again. Sign in and turn alerts on again. When you open the app after a login has expired, the login page says "Alerts on this device were turned off. Turn them on again after signing in." A device that turned alerts on with an earlier version is tied to a login the next time you open the app on it while signed in; until then only **Log out all browsers** (or `rotate` plus a restart) ends its alerts.

**Snooze and quiet hours**

- While alerts are quiet, **no push goes to any device**. A suppressed **Needs your input**, **Finished** or **usage** alert is **dropped, not queued**: a lead that finished during the night stays silent at 07:00. The activity log still records it, and the timeline shows it as a marker. The opt-in **question** and **result** alerts and the **monthly limit** alerts are **held** instead: one push goes out when snooze or quiet hours end, if the item still applies.
- The time zone is the one of the **device that saved last** (a phone abroad moves the window with it).
- A snooze further than 7 days ahead is stored as "no snooze". "Log out all browsers" clears a standing snooze; quiet hours stay, because they are a setting.
- The **test notification** is never suppressed.
- A device clock that is much wrong can show "Not confirmed" for a snooze, or hide the indicator while the server still mutes.

## The activity log

- **What it lists.** The decisions of the alert paths: a lead that **needs input**, one that **finished**, and **usage alerts**. A row is either **pushed** (handed to the push service; it does not prove a device got it) or **held back: snooze** / **held back: quiet hours**. The opt-in question and result alerts and the monthly limit alerts are not rows in this log; they only push.
- **Where you see it.** Only the **blocked** and **finished** rows of the last 500 events, as markers on the [Activity](Work-timeline.md) page. The Activity screen, its unread count, its **clear all** chip and the dot on the phone's menu button were removed. Usage rows are not shown anywhere in the app now; they stay in the file. The container `.git` warnings are on the [System health](Diagnostics.md) tab.
- **No log without push.** The alert paths exist only when push is configured; without it there are no markers.
- **A bridge for later.** The server still answers `activity.list` and `activity.clear` over the websocket, but no screen in the app sends them. To empty the log, stop the service and remove the file (see the operator notes below).
- A marker of a session you deleted simply stays on its row until it leaves the window.
- **What a stolen login can read:** the last 200 events of any age (session names, when your agents finished, your snooze and quiet-hours schedule), and the same from the markers. The pushes themselves never reach a thief. The remedy is **Log out all browsers**, then change the token.
- **Fake `view` reports can keep rows out:** a client that claims "the owner is looking at that tab" suppresses that alert and its row.

## The app icon badge

- The Home Screen icon only ever shows how many events happened while the app was closed. Opening the app clears it. Held-back events count too. The opt-in question and result alerts are pushes only: they are not counted in the badge.
- The badge is **per device** and needs the notification permission: iOS 16.4 or newer (and the per-app **Badges** switch in iOS Settings). Android and desktop browsers have no or only a partial Badging API; the icon then stays empty.
- After the service is updated, swipe the app away and open it once on each device. The badge starts after that first open.

## Settings

| Setting | Where | Default |
|---|---|---|
| Alerts for the lead agent | Settings > Alerts | off, per device |
| Alert when the lead asks a question | Settings > Alerts, after **Snooze alerts** | off, server, all devices |
| Alert when a result needs approval | same tab, after the question switch | off, server, all devices |
| Wait before alerting | same tab | 2 min |
| Snooze alerts | same tab | none |
| Quiet hours | same tab | off, 22:00 to 07:00, at most 16 h |
| `alertIgnoreSessions` | `config.json` | `["webui-test-"]` |
| `pushSubject` | `config.json` | the first `https:` entry of `allowedOrigins` |

Files next to `config.json`: `push.json` (device subscriptions) and `vapid.json` (the key pair), both mode 0600. The two opt-in alert switches are the `decisionAlerts` key in `settings.json` (`{"ask": false, "result": false}` by default).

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
