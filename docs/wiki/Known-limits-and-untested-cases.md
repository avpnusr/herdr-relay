# Known limits and untested cases

> What has not been tried on real devices, and the small facts that do not fit on a feature page.

## What it is

Most of herdr-webui is covered by automated tests, but some things need a real phone, a real provider or a real night of use. They are listed here, per feature, so you know what to watch for. The second part of each block holds small operational facts. Every block links back to its feature page.

## How to use it

1. Find the feature you rely on.
2. Read **Not tried yet**: if one of those cases is yours, test it once before you depend on it.
3. Read **Good to know** for the small facts.

## Quota guard and usage

Feature page: [Usage and quota](Usage-and-quota.md).

**Not tried yet**

- The status line "Waiting for Claude quota until ..." in a real [session](Home.md#session).
- The switch on a phone releasing a waiting agent within about 31 seconds.
- An Ollama top-up releasing a waiting [worker](Home.md#agent-lead-and-worker).
- How the summary line of the guard reads in everyday use.
- The real jitter of the reset time of a limit (it decides when a usage alert can fire).

**Good to know**

- A waiting agent shows the status line "Waiting for Claude quota until ...".
- A usage alert needs a fresh reading; one older than 6 hours never alerts.

## Push alerts, snooze and quiet hours

Feature page: [Notifications and activity](Notifications-and-activity.md).

**Not tried yet**

- **Send test notification** on a phone: the first real delivery through Apple and Google.
- The iOS permission prompt and its rule that the prompt must appear inside the tap.
- A real lead finishing while the phone is locked.
- How long alerts take to come back after iOS suspended the app (the server counts a "you are looking at it" report older than 45 seconds as gone).
- Whether the push subscription survives an update of the app's service worker on a real iPhone.
- Focus modes and battery settings on both platforms.
- Whether Apple accepts an `https:` push subject. If Apple answers `BadJwtToken`, set `pushSubject` to a `mailto:` address.
- Real alerts arriving, or not, during a whole night with quiet hours on.
- How the time inputs of quiet hours behave on iOS.
- A snooze across a daylight-saving change.
- Clocks that are wrong: a phone clock behind the server shows a snooze as "Not confirmed"; a clock more than 1 hour behind turns a 1 hour snooze into "Not confirmed"; a clock ahead of the server by more than the remaining snooze hides the indicator while the server still mutes.

**Good to know**

- A turn so short that it falls between two reads of the session tree cancels no pending alert.

## Activity feed and the icon badge

Feature page: [Notifications and activity](Notifications-and-activity.md#the-activity-feed).

**Not tried yet**

- The real iPhone badge: it appears on a push, is cleared when the app opens, and a push while the app is open leaves it at 0.
- The **Badges** permission in iOS Settings > Notifications.
- The held-back rows of quiet hours over a whole night.
- The Activity view and the drawer dot on a phone.
- Android and desktop browsers: they have no or only a partial Badging API.

**Good to know**

- If the activity log is lost and the new running number passes a device's old cursor before that device reconnects, that device **under-counts** (it misses some events in its badge). The other way round, a device counts every event of the new log as new.

## The Reply box

Feature page: [Replying to agents](Replying-to-agents.md).

**Not tried yet**

- The iOS keyboard, dictation and the bottom sheet on a real phone: the keyboard must open on the tap and must not hide the box.
- How real pi and Claude Code treat the text. A trace shows pi takes one message with two lines; a line break in a shell submits early.
- A reply sent right after the agent exited: the status can be up to 5 seconds old, and herdr refuses such a [pane](Home.md#pane) itself.
- A reply that arrives during a permission dialog: the Enter would approve it.
- A herdr restart between the check and the send: the reply is refused and nothing is typed.

**Good to know**

- herdr answers about 300 to 400 ms after the text was typed. The dialog closing means "typed", not "accepted".
- A reply starting with `/` runs an agent command; for example `/exit` ends the session. That is accepted on purpose.

## Attach a picture

Feature page: [Replying to agents](Replying-to-agents.md#attach-a-picture-details).

**Not tried yet**

- An upload over a weak connection.
- The iPhone picker (Photos library and Files) and a HEIC photo.
- A big photo and how it looks after the shrink.
- A real agent (pi and Claude Code) reading `picture: <path>`.
- How pi shows a 2000 px PNG.
- Firefox and WebKit: the automated browser tests run Chromium only.

**Good to know**

- An upload that takes longer than the 30 second request timeout fails and nothing is stored (a 3 MiB picture needs about 100 KB/s).
- At most 4 uploads run at once; a fifth gets "busy" with a retry hint of 5 seconds.
- pi re-encodes every image it reads to at most 2000 px (4.5 MiB as base64) itself.

## Quick replies

Feature page: [Replying to agents](Replying-to-agents.md).

**Not tried yet**

- How the chips and the editor feel on a phone.

## Ideas

Feature page: [Ideas](Ideas.md).

**Not tried yet**

- Dictation into the Add window on an iPhone.
- Saying "add idea: ..." to a real lead after the install and a restart of the lead's pi, and seeing it appear.
- A lead moving an item to doing and to done while it works.
- `env | grep HERDR_` in a pane of the default session (the socket-path fallback covers a missing variable).
- How the chip and the list feel on a phone.

## Session order and renaming a tab

Feature page: [Sessions and the pane grid](Sessions-and-the-pane-grid.md).

**Not tried yet**

- Reordering sessions and renaming a [tab](Home.md#tab) on a real phone.
- The iOS keyboard: it must open inside the tap on the pencil, and the check mark must still work after the field was blurred.
- The tab strip scrolled sideways while the rename field is open.
- Double-width characters in herdr's own tab bar.
- A team script that finds its tab by label after a rename.

**Good to know**

- herdr itself has no limits for tab names; the 40 character rule and the cleaning of the text belong to the web UI, which is the only filter.
- An older server version drops the saved session order the next time it writes its settings file; the order is then automatic again.

## Teams

Feature page: [New sessions and teams](New-sessions-and-teams.md).

**Not tried yet**

- Starting a real team from a phone (the dialog, the confirm screen, the 30 to 60 second wait).
- Whether the suggestions feel right for your usual jobs.
- The `crew` layout with four roles.
- The lead's name `<session>.lead` in the real list of pi sessions, and that your pi accepts `--name` for it.
- The real script's `roles --json` under the service's `PATH` (`jq`, `bash` 4.4 or newer, `pi` on `sessionPath`).
- A live check with the real script on a throwaway session.
- A restart of the service in the middle of a team.
- A team in a **container** with real model traffic from many workers through one Claude token, and the first Take control of its many panes. A restart of the service in the middle of a container team does not stop the team: it keeps building inside the container, but the panel of the old session may say "partial" although the team ends up complete (the tree in the sidebar is the truth).
- A dialog closed before it is done: the result panel is lost, the tree is the truth.

## Terminals and text size

Feature pages: [Terminals: reading, control and history](Terminals-fill-and-control.md) and [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md#text-size).

**Not tried yet**

- How the text size reads on a real phone, and finger panning in the terminal scroll area on iOS.
- The text scaling of the operating system on top of the setting.
- The **Extra large** layout on a small phone.

**Good to know**

- The [journal](Home.md#journal) line of a take control carries `size_source`: `pty` (the real size), `applied` (the last size the server applied) or `estimate` (the layout).
- In the History view, keys typed in other fields never close it, and scrolling past the bottom does not close it either.

## Container sessions

Feature pages: [Container sessions](Container-sessions.md) and [Network and security](Container-sessions-network-and-security.md#residual-risks).

**Not tried yet**

- A real pi turn with a real Claude token and Ollama key inside a container.
- A signed commit and a push with the dedicated key to your Git server.
- Real allowlisted traffic: Claude, Ollama, your Git server over ssh, GitHub.
- How the memory and CPU limits feel in daily work.
- A reboot of the host with container sessions present.
- Other hosts: SELinux, cgroup v1, other Podman versions, a user id other than 1000, other processor architectures.
- The `Host:`-header fronting residual of the allowlist proxy.
- How the wording of the container-status hint reads on a phone.

**Good to know**

- The quota guard does not wait inside containers.

## Settings and backgrounds

Feature page: [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md).

**Not tried yet**

- A picture from an iPhone through the picker: a pick from the Photos library is usually converted to JPEG, a pick from Files may pass HEIC.
- A very big iPhone photo (for example 48 megapixels, about 190 MB decoded): decode time and memory on the phone.
- How readable a real photo is under each picture strength (the contrast test proves the numbers for a white picture, not for yours).
- Scrolling smoothness on a phone with a picture behind the terminals.
- How the four presets look in each of the three palettes.
- Firefox and WebKit (the automated tests run Chromium only).
- The look of the size hint (the row and column chip at the bottom of a pane) over a picture.

**Good to know**

- If the server cannot write `settings.json`, the journal says `settings_write_failed`, and `settings_write_recovered` when the disk works again.

## See also

- [Troubleshooting](Troubleshooting.md)
- [FAQ](FAQ.md)
- [Security model](Security-model.md)
