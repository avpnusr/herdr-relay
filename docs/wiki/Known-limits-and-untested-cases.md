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

## Usage meters

Feature page: [Usage and quota](Usage-and-quota.md).

**Not built yet**

- Meters for other providers, and a cost-based **budget** meter for a provider that has no quota API: the status bar and the Settings tab are generated from a provider-neutral meter list, but only Claude, Ollama and Radius feed it.

**Good to know**

- The **Radius** pace tick assumes the billing period is always **31 days**; the reading carries only its end date. A period that is longer or shorter would make the tick and the pace wrong.

**Not tested**

- The new status bar and Settings tab were checked in a headless browser against faked readings (wide and phone width), not on a real phone.

## Provider failover (Radius)

Feature page: [Usage and quota](Usage-and-quota.md). Live check: [docs/live-provider-failover.md](../live-provider-failover.md).

**Not tried yet**

- A real switch of a running agent to Radius and back (the unit tests cover the decision, the live check is the owner's step).
- The cost of a real switch: the first turn on Radius is uncached, so an Opus session with 800k tokens of context costs about 4 USD.
- What the pi status line and the notification look like during a real switch.
- A whole team switching at once (every twin session switches at its next turn, on the same reading).
- A switch back home while a tool loop is running (the switch home happens at the first turn of a prompt).

**Good to know**

- The switch needs pi to support `setModel` from `turn_start` (verified with pi 1.10.0). An older pi keeps the wait instead of the switch.
- A Radius answer carries **no rate-limit headers**, so the plan credit comes from the Radius billing API, not from the reply. The numbers are the credit of the seat (a heavy tier seat) on the monthly billing date; unused credit does not carry over.
- The model ids that exist on Radius today are `claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3`, `glm-5.3-flash` (the same id on both providers). There is no cross-model fallback (never Opus to Sonnet).
- A reading older than 15 minutes is unknown: no agent moves **to** Radius, and an agent that is already on Radius keeps running.
- The Radius credit is only one window: it resets monthly, not every 5 hours. A session on Radius with **Stay on the other provider** can stay there for weeks.
- With the pay-as-you-go overflow off, the loss of a switch is bounded by the plan you paid for.

## Backup and restore

Feature page: [Backup and restore](Backup-and-restore.md).

**Not tried yet**

- A restore onto a real second host and a real move of the service.
- A backup written to a FAT or exFAT USB stick (the code has a fallback for file systems without hard links, tested with a fake error only).
- A restore with a config directory that is a symlink managed by a dotfile tool, on a real machine.
- An archive close to the limits (64 MiB).

**Good to know**

- The Claude credentials are never in the backup: log in to Claude again on the new host.
- A key file that lives outside the config directory is restored only when it already exists on the new host.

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

## Needs-you ages and the push tap

Feature pages: [Sessions and the pane grid](Sessions-and-the-pane-grid.md) and [Notifications and activity](Notifications-and-activity.md).

**Not tried yet**

- The push tap that opens the Reply box on a real phone: a cold start from the lock screen and an app that is already running.
- The small age after the agent name on a real phone.

**Good to know**

- The times live in the memory of the service. After a restart of the service, or of herdr itself, an agent that was already `done` shows no age and is not in the "needs you" list until its next change. A short reconnect of the same herdr server keeps the ages.
- An old push of a session that herdr restarted can name a pane id that another agent has now. The Reply box then shows the name of that pane, and sending goes through the usual checks.
- A pane that briefly reports `unknown` keeps its old age: a glitch is not a new state.

## Activity log and the icon badge

Feature page: [Notifications and activity](Notifications-and-activity.md#the-activity-log).

**Not tried yet**

- The real iPhone badge: it appears on a push, is cleared when the app opens, and a push while the app is open leaves it at 0.
- The **Badges** permission in iOS Settings > Notifications.
- The held-back rows of quiet hours over a whole night.
- Android and desktop browsers: they have no or only a partial Badging API.

**Good to know**

- The Activity screen is gone: usage rows are written to the log file but shown nowhere in the app. The container **.git** warnings moved to the [Diagnostics](Diagnostics.md) tab (read from the persisted container state, not from the log). The server still answers `activity.list` and `activity.clear`, but no screen sends them, so the log can only be emptied by removing the file.
- If the activity log is lost and the new running number passes a device's old cursor before that device reconnects, that device **under-counts** (it misses some events in its badge). The other way round, a device counts every event of the new log as new.

## Work timeline

Feature page: [Work timeline](Work-timeline.md).

**Not tried yet**

- The page with a full month of a real team on a phone, and a 30-day cold read on a much larger home folder than the one it was tuned on.
- Pi session names written by `pi --name` or an alias on every code path: the page trusts the last `session_info` entry of a file.

**Good to know**

- **Bars are an estimate.** A pause of up to 3 minutes after a finished reply and up to 30 minutes while a tool or the model runs stay in one bar. A tool that runs longer than 30 minutes without writing anything splits the bar.
- **Alert markers** exist only for the last 500 alerts and only on the **lead** row of a team whose name equals the herdr session. A team without a lead row, or a lead whose pi session has no name (it shows as a plain `pi` row), gets no marker.
- **Not shown:** container agents (their pi files live in the container), the runs of pi's sub-agents, a handoff whose other end is outside the range or the scanned files, and a file that is older than the longest range.
- **Same name, one row.** Two agents with the same name merge into one row; a file named like another agent joins that agent's row (the names are labels in your own files).
- **Caps.** At most 60 rows, 800 handoffs, a bounded number of bars (the oldest go first) and 300 files; a cut is shown as **incomplete**. A 30-day view of many teams will often say so: pick one team.
- **Cost** is pi's own estimate, as in Today by session. No hover card: a bar opens on tap, click or Enter.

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

## Worker queue

Feature page: [Worker queue](Worker-queue.md).

**Known limits:** the pane check of `herdr-queue` is advisory (any process of your user can claim a pane id); a worker that forgot `herdr-queue done` blocks until the lead runs `done`; the log is never compacted (delete it when nothing is open); renamed team roles are not queueable; there is no view in the browser yet; the idle clocks live in memory. **The line to the lead:** the check for an open dialog in the lead's pane reads the last lines of the screen and knows the usual pi dialogs (`/model`, `/settings`, the fork picker and others that show an `Esc to cancel` style hint); it can miss `/tree`, `/resume`, the `/login` list and a dialog of an extension with its own hints, and a lead pane that is scrolled up is never written to. A draft typed on the physical terminal (not in the web interface) is not seen: only input from the web interface counts. Any key sent from the web interface to the lead's pane, including automatic replies of the terminal (focus changes, mouse reports) while a tab holds control, silences the lines until the next turn of the lead starts (merely viewing the pane, which takes the control lease by itself, does not); a turn shorter than the 5-second check can be missed, which also keeps the lines silent. Only the last 512 panes with web input are remembered. A `free` line costs the lead one extra turn per drained queue.

**Queue page limits:** a worker that forgot `done` still shows as running; the "restarted" warning needs a team started or relaunched with the current team script (a pi restarted by hand is not detected); the page is the server's view at the moment of the ask (every 5 seconds); two team-script runs at once on one `state.json` are last-writer-wins; a bare error answer from an old server while the page asks ends its loop (reload after updating the server); the page reads the team folder from the newest queued brief while the delivery uses the oldest open one; a queue log the server cannot read, or a queue folder that is not private, shows as "No queue yet" (the delivery does nothing for it either).

**Tried on the real host (2026-12-17):** the install through the Ideas installer, `herdr-queue add` with a relative path, a restart of the server with an idle worker (the first brief arrived about 76 seconds later), `done` by the worker and the second brief arriving about 1.5 minutes later (a 60-second idle wait plus the 5-second check), `herdr-queue list`.

**Not tried yet**

- A session paused by a spend limit: nothing is delivered until Continue (covered by tests only).
- `hold` and `release` on a real team, and a worker that forgets `done`.
- A pi that was restarted after the install loading the skill (the GO text already carries the instructions).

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
- The presets and the model menus on a real phone, and a real team start with a changed model and a changed lead model.
- A live check that the lead really starts on the catalogue's lead model (`--model` after `--name`) with your pi version.
- The senior developer's escalation in practice: it is a rule in the protocol text, not enforced.
- The `crew` layout with four roles.
- The lead's name `<session>.lead` in the real list of pi sessions, and that your pi accepts `--name` for it.
- The real script's `roles --json` under the service's `PATH` (`jq`, `bash` 4.4 or newer, `pi` on `sessionPath`).
- A live check with the real script on a throwaway session.
- A restart of the service in the middle of a team.
- A team in a **container** with real model traffic from many workers through one Claude token, and the first Take control of its many panes. A restart of the service in the middle of a container team does not stop the team: it keeps building inside the container, but the panel of the old session may say "partial" although the team ends up complete (the tree in the sidebar is the truth).
- A dialog closed before it is done: the result panel is lost, the tree is the truth.
- **An unknown lead model fails the whole start.** The lead is started by the server itself with `--model`; if pi does not know that id (for example a `radius/` model on a machine without that provider) the start fails and the new session is removed again. A worker with an unknown model fails alone and the result panel names its role. Not checked live yet.
- **Models.** The menus list a fixed set of model ids; pi may not know one of them (the worker then fails to start and the result panel names the role). A new model needs a code change. The thinking level of a role cannot be changed in the dialog. Containers cannot change models yet. The `relaunch` fallback trusts the model recorded in the team's `state.json` (a pane process could change it; it only reaches the next hand-run `relaunch`).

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

## Diagnostics

Feature page: [Diagnostics](Diagnostics.md).

**Not tried yet**

- The verdict and the disk row on a machine with many separate filesystems (the unit tests use two fakes only).
- The tab on a Windows or macOS host (the service is written for one Linux host; the disk and load readings are Linux-shaped).

**Good to know**

- The **web build** commit id is HEAD at build time: an uncommitted or dirty tree still bakes an id, and the tab shows *same* while the code differs.
- The four version ids are compared **locally only**. There is no check against the remote: the tab tells you what runs, not what is published.
- A worktree or a reftable-style repo may answer no checkout id: the reader follows symlinks and FIFOs on purpose, refuses odd shapes, and shows
  *Version could not be read* instead.
- The web build's 7-hex commit id is **baked into the app bundle, which is served without a login**, so an unauthenticated visitor to the web address
  can read which version was built. Nothing else is in the bundle metadata. The ids themselves reveal no paths or hostnames.
- A server **older than the app** has no diagnostics surface: it answers nothing and the tab shows *No answer: the server is probably older than this
  app, restart it*.
- The page keeps its last snapshot: when the reading goes older than 45 seconds the verdict turns **Unknown**, it does not silently claim healthy.

## Today by session

**Not tested**

- The row against a very large real history (hundreds of files over many gigabytes): the caps and the incremental reader are covered by unit tests with generated files only.
- The shares on a real phone, and with sessions whose panes work in many different folders at once.

**Good to know**

- The amount is **pi's estimate at API prices**, not a bill. A Claude subscription costs you a flat fee, so a high share means "used the most quota", not "cost the most money".
- A reply is attributed to the **folder of its file**, not to the model or agent that wrote it. Two sessions with panes in the same folder share one row.
- **Container sessions, other machines, and asynchronous subagent runs without a parent file** are not counted. Their spend shows nothing, or lands in *Other* when it is written under a host folder.
- A file rewritten **in place** with the same or a larger size (pi appends, so this is rare) is not noticed until its size shrinks or the day changes.
- A file whose first line is not a valid pi header is **ignored for the rest of the day**, even if valid lines are appended later.
- After a restart, or at local midnight, the scan starts from zero: the first answer may take a moment on a large history.
- *Incomplete* is shown when a limit was hit (300 files, 20 000 directory entries, a line over 1 MiB) and stays shown while the missing dollars are missing.

## Spend limits

Feature page: [Spend limits](Spend-limits.md).

**Good to know**

- The amount is pi's list-price estimate, not a bill. A long model call can overshoot the limit, because a pause only holds the **next** turn.
- Spend is counted from the moment the guard is installed and the pi is restarted, so the first month **under-counts**. Sub-agent runs count only if they carry the marker (not yet confirmed on a real run). Container sessions are not supported.
- If the server is down for 10 minutes the state file is stale and nothing is held. Replies stamped more than 5 minutes in the future are skipped.
- A limit raised while the server is down, followed by a permanently incomplete read, keeps the old pause until **Continue this month** or the 1st of the month.
- The pause is a courtesy brake: an agent of the same user can edit the state file or the installed extension. A second herdr-webui instance that shares the cache folder overwrites the state file of the first.
- There is no check that the budget wiring in `main.ts` is started (no seam for a test): the end-to-end test is the proof.

**Not tried yet**

- The real push alert at 80 % and at 100 % on a phone, and a real paused agent (the live check with the installer on the real home).
- Whether the runs of pi's sub-agents carry the marker.

## See also

- [Troubleshooting](Troubleshooting.md)
- [FAQ](FAQ.md)
- [Security model](Security-model.md)
