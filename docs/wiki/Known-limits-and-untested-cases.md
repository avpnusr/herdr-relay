# Known limits and untested cases

> What has not been tried on real devices, and the small facts that do not fit on a feature page.

## What it is

Most of herdr-webui is covered by automated tests, but some things need a real phone, a real provider or a real night of use. They are listed here, per feature, so you know what to watch for. The second part of each block holds small operational facts. Every block links back to its feature page.

## How to use it

1. Find the feature you rely on.
2. Read **Not tried yet**: if one of those cases is yours, test it once before you depend on it.
3. Read **Good to know** for the small facts.

## Setup wizard in the browser

- **Never run on a clean machine or account.** The end-to-end test uses a real browser, server and herdr, but stand-ins for `npm`, `pi`, `loginctl`, `systemd-run` and `systemctl`.
- Not tried for real: installing pi or its add-ons from the registry, signing in to a provider, a model answering the reply or tool test, saving a key through **Enter API key** against a real login, the HTTPS, Tailscale and reverse proxy paths, containers, the meters, a phone, Debian 12 or Ubuntu 22.04.
- **Login saved** means only that pi stores a login; it can be expired or refused. Only **Test reply** proves that a provider answers, and only **Test tools** proves tool use (where a tool test is offered). An extension provider that pi does not know has its reply test run with your installed extensions, and its tool support reads **Tool support not verified**.
- **Test marks are kept on disk, one per provider.** The last reply and tool mark (model, fixed word, time, milliseconds) is stored in `~/.config/herdr-webui/provider-marks.json` (mode `0600`, at most 64 providers and 64 KiB, no secret, provider name or model response). Marks survive a restart and are never shown on another screen; a file that is missing, corrupt, foreign-owned or readable by others is ignored. A mark older than seven days adds **Old result: test again**. Saving a new key clears that provider's marks; only the last test of each kind is kept.
- A **new install** that leaves step 4 as it is gets **Use Pi's default** (saved as `modelDefault: { mode: "pi" }`), and a team in a container is refused while that or any Relay default is set. Choose **Keep the current model mix** in Settings, **Providers & models**, to run container teams again.
- A model choice of **Use Pi's default** on a team depends on pi's model list at start; under **Keep the current model mix**, standard models that pi does not list are named on the confirm screen with **Start anyway**, because pi is not switched to another provider.
- The final check does not prove that alerts reach your phone.
- After **Finish**, opening setup again starts at step 1. A test session from before a reload reads **Not checked**.
- If an interrupted Apply is followed by a second Apply that fails, the rollback returns to the state before the first of the two.
- The pi packages are installed at fixed versions; what they depend on is resolved by npm at install time.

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

- Meters for other providers, and a cost-based **budget** meter for a provider that has no quota API: the top-bar rings and the Usage & budget page are generated from a provider-neutral meter list, but only Claude, Ollama, Radius and OpenAI feed it.

**Good to know**

- The **Radius** pace tick assumes the billing period is always **31 days**; the reading carries only its end date. A period that is longer or shorter would make the tick and the pace wrong.

**Not tested**

- The usage rings and the Usage & budget page were checked in a headless browser against faked readings (wide and phone width), not on a real phone.

## The OpenAI meter

Feature page: [Usage and quota](Usage-and-quota.md).

**Not tried yet**

- The OpenAI meter in the app on a real plan: the provider's answer was read once by hand (status and field names), but the numbers were not yet compared with the provider's own usage page.
- The OpenAI meter was checked in a headless browser against faked readings (wide and phone width), not on a real phone.

**Not built yet**

- The OpenAI meter feeds **nothing else**: no usage alert, no quota guard and no provider failover. Only the meter and its block in the Usage & budget page use it.

**Good to know**

- The endpoint is **not documented** by the provider. It may change, throttle the requests or refuse them (a 403 when the client does not look like the expected one); then the meter degrades to a short text instead of a bar. The other meters keep working.
- The service **never refreshes** the login: pi renews it when you use it. An expired login shows a dim meter and the note "OpenAI login expired: use pi with openai-codex to renew".
- The **weekly reset time slides**: it is not a fixed schedule (it moves while nothing is used), so the tick of the week is a hint and not a promise.
- A **Team plan** shows only the weekly window; there is no 5-hour window to show.
- The reading lives **in memory only**: after a restart the meter is empty for 5 to 30 seconds, until the first poll answers. There is no file with the numbers.
- A **symlinked** auth file and a file whose mode is not exactly `0600` are refused: the meter then says "no credentials" instead of reading it.
- A key file path (`ollamaKeyFile`, `radiusKeyFile`, `claudeCredentialsFile`) that is the same file as `openaiAuthFile` is refused in `config.json`.
- A **restore** takes that path check from the config of the archive: a hand-made archive without `openaiAuthFile` skips this one check (the same gap as for the Claude credentials file).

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
- The model ids that exist on Radius today are `claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3`, `glm-5.3-flash` (the same id on both providers). `claude-opus-5-6` and `claude-sonnet-5-6` are not there yet, so a 5.6 session is never moved to Radius. There is no cross-model fallback (never Opus to Sonnet).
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
- A backup and restore that carries the work records on a real second host, and an older version refusing such a backup (unit tests only).

**Good to know**

- The Claude credentials are never in the backup: log in to Claude again on the new host.
- A key file that lives outside the config directory is restored only when it already exists on the new host.
- **The work records** (`queue/<session>.jsonl`, `queue/archive/<session>/*.jsonl` and `work/<session>/log.jsonl`) are in the backup, within 32 MiB and 1,000 files (16 MiB per file); **handed-in files are not**, so the viewer says "File no longer available." after a restore and the file names stay in the records. A restored queue log is history only: assign open work again. A live queue log is never written as `queue/<session>.jsonl`; it becomes new archive segments, and an older version refuses the whole backup with `error: entry "…" is not allowed` (update the older host first). A host's own work log is kept ("a work log is already there; it is kept and the one in the backup is not restored").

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
- The **What happens next** preview in the browser with alerts on (the fixture had none).
- A real opt-in **question** or **result** alert on a phone, and the **Finished** suppression when the lead asks a question and then stops within a minute.
- A real tap on a usage or monthly limit alert landing on the provider card or the session's limit row (focus and scrolling are covered by unit tests with a faked DOM, not on a device).

**Good to know**

- **Alerts set up with an earlier version** are tied to a login only when you open the app on that device while signed in. Until then they outlive the login.
- A turn so short that it falls between two reads of the session tree cancels no pending alert.
- **What happens next** is a preview for right now, from the snooze, quiet hours and wait currently shown. It changes no setting and sends nothing.
- The opt-in **question** and **result** alerts are pushes only: they are not rows in the activity log and do not count in the app icon badge. The monthly limit alerts are not activity-log rows either.
- A device still running an older service worker shows the generic "herdr: attention needed" for the opt-in question and result alerts, and its tap only opens the app. Swipe the app away and open it once to pick up the new worker.

## Needs-you ages and the push tap

Feature pages: [Sessions and the pane grid](Sessions-and-the-pane-grid.md) and [Notifications and activity](Notifications-and-activity.md).

**Not tried yet**

- The push tap that opens the room's reply field on a real phone: a cold start from the lock screen and an app that is already running.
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

- The Activity screen is gone: usage rows are written to the log file but shown nowhere in the app. The container **.git** warnings moved to the [System health](Diagnostics.md) tab (read from the persisted container state, not from the log). The server still answers `activity.list` and `activity.clear`, but no screen sends them, so the log can only be emptied by removing the file.
- If the activity log is lost and the new running number passes a device's old cursor before that device reconnects, that device **under-counts** (it misses some events in its badge). The other way round, a device counts every event of the new log as new.

## Activity and the work timeline

Feature page: [Activity: highlights, timeline and missions](Work-timeline.md).

**Not tried yet**

- The page with a full month of a real team on a phone, and a 30-day cold read on a much larger home folder than the one it was tuned on.
- Pi session names written by `pi --name` or an alias on every code path: the page trusts the last `session_info` entry of a file.
- The **Event type** filter in the browser, and the skipped-lines and today's-assignments lines in the browser (unit tests only).
- **By mission** in a real browser with real server data, and on a real phone: it was checked in a browser against stubbed answers only. **Highlights** and the **Timeline** have e2e checks with the real server and a fake pi (not a running real team). **Older**, a custom range, **All sessions** and **Follow handoff** were not clicked in a browser; an unrecorded-assignment entry ("Not attributable") was not tried on a real team.

**Good to know**

- **One page, three views.** The old Timeline page is now the **Timeline** view of the Activity page; `#/activity` opens **Highlights**, `#/timeline` opens the Timeline, and `#/activity?view=mission` opens **By mission**. View and filters live in the address. An old bookmark to the activity page shows Highlights instead of the old event list.
- **An entry is an assignment and a day.** Highlights and By mission group the recorded work of an assignment on one day; an unrecorded assignment (work that started without one) is one entry per agent and day, shown only while no filter is set and the loaded journal is whole. An assignment whose "assigned" record is not loaded says "Not attributable".
- **The order is frozen while an entry is open**, so it does not jump when new records arrive; an entry that got new records while open says "N new after closing".
- **Bars are an estimate.** A pause of up to 3 minutes after a finished reply and up to 30 minutes while a tool or the model runs stay in one bar. A tool that runs longer than 30 minutes without writing anything splits the bar.
- **Skipped lines** are counted as lines, not files: the page says **N lines were too long to read and were skipped.**
- **Today's recorded assignments.** The line with today's recorded assignments counts only the newest recorded assignments the queue answer still holds, so it says **at least**; decisions are never counted because they are not recorded.
- **Alert markers** exist only for the last 500 alerts and only on the **lead** row of a team whose name equals the herdr session. A team without a lead row, or a lead whose pi session has no name (it shows as a plain `pi` row), gets no marker.
- **Not shown:** container agents (their pi files live in the container), the runs of pi's sub-agents, a handoff whose other end is outside the range or the scanned files, and a file that is older than the longest range.
- **Same name, one row.** Two agents with the same name merge into one row; a file named like another agent joins that agent's row (the names are labels in your own files).
- **Caps.** At most 60 rows, 800 handoffs, a bounded number of bars (the oldest go first) and 1000 files; a cut is shown as **incomplete**. A 30-day view of many teams will often say so: pick one team.
- **Cost** is pi's own estimate, as in Today by session. No hover card: a bar opens on tap, click or Enter.

## The Reply box

Feature page: [Replying to agents](Replying-to-agents.md).

**Not tried yet**

- The iOS keyboard, dictation and the bottom sheet on a real phone: the keyboard must open on the tap and must not hide the box.
- How real pi and Claude Code treat the text. A trace shows pi takes one message with two lines; a line break in a shell submits early.
- A reply sent right after the agent exited: the status can be up to 5 seconds old, and herdr refuses such a [pane](Home.md#pane) itself.
- A reply that arrives during a permission dialog: the Enter would approve it.
- A message to a **working** pi agent is sent without looking at the screen, so a confirmation dialog that pi opens in the middle of its turn, before herdr reports the agent as blocked, would receive the text and the Enter. The spike covered selection lists only. Message a working agent only when you do not expect it to ask for an approval.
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

**Good to know**

- The saved-chips preview appears only after the server's list has arrived; before then no preview is shown, so the starter defaults are not presented as saved replies. A changed text saves on blur or Enter, and a move or delete after a short pause.

## Ideas

Feature page: [Ideas](Ideas.md).

**Not tried yet**

- Dictation into the Add window on an iPhone.
- Saying "add idea: ..." to a real lead after the install and a restart of the lead's pi, and seeing it appear.
- A lead moving an item to doing and to done while it works.
- `env | grep HERDR_` in a pane of the default session (the socket-path fallback covers a missing variable).
- How the chip and the list feel on a phone.
- The **title**, **priority**, linked **task** and **archive** of an idea, and the search and the two filters, were checked in the browser against mock data only.
- **Turn into mission** has an e2e check with the real server and queue CLI in a throwaway session with a fake pi; **Turn into assignment** and the **Open the assignment** link of a linked idea were checked in a browser against stubbed data only, not on a real team.

## Worker queue

Feature page: [Worker queue](Worker-queue.md).

**Known limits:** the pane check of `herdr-queue` is advisory (any process of your user can claim a pane id); a worker that forgot `herdr-queue done` blocks until the lead runs `done`; the idle clocks live in memory. **The log and its rotation:** the live log is rotated once it has grown past 384 KiB and the rotation would save at least 48 KiB, keeping all open work, holds, waits, asks and the newest 20 finished assignments; older closed work moves to `queue/archive/<session>/NNNNNN.jsonl`. The service reads both, but the `herdr-queue` command reads only the live log, so done, drop or deliver for an archived task answers `not found` until the lead updates the CLI or finishes open work first; a failed rotation waits for another 48 KiB of growth and loses nothing. The work log (`work/<session>/log.jsonl`) is capped at 16 MiB and is not compacted or split yet. **The line to the lead:** the check for an open dialog in the lead's pane reads the last lines of the screen and knows the usual pi dialogs (`/model`, `/settings`, the fork picker and others that show an `Esc to cancel` style hint); it can miss `/tree`, `/resume`, the `/login` list and a dialog of an extension with its own hints, and a lead pane that is scrolled up is never written to. A draft typed on the physical terminal (not in the web interface) is not seen: only input from the web interface counts. Any key sent from the web interface to the lead's pane, including automatic replies of the terminal (focus changes, mouse reports) while a tab holds control, silences the lines until the next turn of the lead starts (merely viewing the pane, which takes the control lease by itself, does not); a turn shorter than the 5-second check can be missed, which also keeps the lines silent. Only the last 512 panes with web input are remembered. A `free` line costs the lead one extra turn per drained queue.

**Queue screen limits:** a worker that forgot `done` still shows as running; the "restarted" warning needs a team started or relaunched with the current team script (a pi restarted by hand is not detected); the screen is the server's view at the moment of the ask (every 5 seconds); the assignment rows show the recorded work only when the work records answer, and the queue view still falls back to the old per-worker cards without them; two team-script runs at once on one `state.json` are last-writer-wins; a bare error answer from an old server while the screen asks ends its loop (reload after updating the server); the screen reads the team folder from the newest queued brief while the delivery uses the oldest open one; a queue log the server cannot read, or a queue folder that is not private, shows as "No queue yet" (the delivery does nothing for it either); an **old browser tab** refuses the queue answer with the new `assignments`, `waits` or `work.head` fields until it is reloaded.

**Tried on the real host (2026-12-17):** the install through the Ideas installer, `herdr-queue add` with a relative path, a restart of the server with an idle worker (the first brief arrived about 76 seconds later), `done` by the worker and the second brief arriving about 1.5 minutes later (a 60-second idle wait plus the 5-second check), `herdr-queue list`.

**Not tried yet**

- A session paused by a spend limit: nothing is delivered until Continue (covered by tests only).
- `hold` and `release` on a real team, and a worker that forgets `done`.
- A pi that was restarted after the install loading the skill (the GO text already carries the instructions).
- The queue-log rotation on the live service, and a backup of the work records restored on a real second host (unit and integration tests only).

## New assignment

Feature page: [New assignment](New-assignment.md).

**Known limits**

- **Assignments are recorded, not detected.** A task title, summary and "assigned by" exist only when the lead (or a role, for itself) ran `herdr-queue assign` or `add --title`, or when the assignment was created in the browser. Work sent by a plain message has no title and no record.
- **Only in a running session with a team folder.** A stopped session and a container session do not show the form or the buttons that open it.
- **What can change later.** While an assignment is queued, its title, description, expected outcome, additional instructions, priority and linked mission can be edited; an emptied title or description is left as it is, an emptied expected outcome or instruction clears it. Started assignments refuse edits and reassignment. Approval and independent review settings are fixed when the assignment is created.
- **Work the lead queued with the command line** keeps the lead's brief: the browser can change only its title and priority, never its description, instructions or members, so it cannot be reassigned there. Use `herdr-queue` for that work.
- **Assign again needs the record.** If the row's record cannot be read, no form opens and the page says "Nothing was opened."
- **Text limits.** The free text of one assignment (text, expected outcome and instructions together) is limited to 64,000 characters; the form refuses more with "Too long: N of 64000 characters." and a picked file that would pass the limit is not loaded. A title is at most 80 characters stored. A description written with line breaks loses the breaks in the mission (the assignment keeps its text).
- **Writes are limited** to 2 per second and 30 per minute per login; above that the form asks you to wait and keeps your input.
- **A verdict starts nothing by itself.** An approval counts only for the newest version and digest of a hand-in; a review verdict does not start a rework assignment on its own.
- In the queue screen and the agent drawer a recorded queue row now expands on tap, so reaching the agent ("Open <name>") takes one more tap than before.

**Not tried yet**

- Creating, editing, reassigning, cancelling and closing assignments against a **real team** with real agents: the browser checks used stubbed answers; the e2e tests create and run assignments with the real server and queue CLI in a throwaway session with a fake pi (editing, reassigning, cancelling and closing are not in e2e).
- The whole form on a real phone; a screen reader on the dialog.

## Missions

Feature page: [Missions](Missions.md).

**Known limits**

- **One state per mission.** Active, Needs attention, Completed and Archived are exclusive: a mission with attention needs does not count as Active in the list or the filter.
- **A mission is not a mission label.** A `herdr-queue --mission <label>` label only groups queue rows. A mission record carries the objective, criteria, state and linked assignments; the old Focus Mode mission line shows only while a team has no mission records.
- **The briefing is a fixed template** built from the records, with no model and no invented summary. The lead's own words are shown separately only when they are newer than the newest completed result; assignments in progress and queued are counted apart.
- **Progress** is counts, never a percentage: "3 of 4 complete", or "at least 3 complete" once the records are cut. A multi-member assignment counts once. "At least N complete" means older records were cut off by the cap.
- **A mission with unreadable records** cannot be completed, and an unreadable work line stops the completion with its fixed message.
- **Answers need the recorded lead.** An answer on a mission page or a work row goes only to the pane the server records as the session's lead and that the live session still shows as lead. With only another unnamed agent running, nothing is sent and the page says **<lead> is not running in this session.**
- **Success criteria are never pre-ticked** in the Complete a mission dialog; a mission without criteria says "This mission has no success criteria." A mission refuses completion while linked assignments are open and lists the open ones.
- **Limits:** title 80 characters, objective 2,000 characters, up to 10 criteria of 200 characters each, single-line texts; at most 200 missions and 400 assignment rows per session; a cut list says `more`. One mission per assignment. Only active missions can be edited, linked or completed; a completed or archived mission cannot be edited, linked or completed again, but its rows stay readable. A mission is never deleted.
- **Usage estimate** comes from pi's cost estimates for the last 30 days only, and counts a lead never. If pi has no figures for linked work or the work is older than 30 days, the text is "Not attributable"; if the records could not be read it says "Could not be read". While a mission page with a usage section open is shown, the timeline range is 30 days; leaving the page restores it.
- `herdr-queue release` stays a command-line action; the browser does not release a mission label.

**Not tried yet**

- The mission list, mission page, mission editor and Complete a mission dialog against a **real team** with real agents: browser checks used stubbed answers; the e2e tests cover creating a mission, assignments, progress, reports, review changes, approval, completion, usage, idea-to-mission and Activity with the real server and queue CLI in a throwaway session with a fake pi, not a running real team.
- A real phone, a screen reader and a forced-colours theme on the mission pages.

## Deliverables

Feature page: [Deliverables](Deliverables.md).

**Known limits**

- **Handed-in files are not in the backup.** After a restore the records keep the file names, but the files themselves are gone and the viewer says "File no longer available."
- **No version is ever overwritten or deleted.** Each hand-in is a new version; up to 20 files of distinct names per hand-in, each at most 8 MiB, and 512 MiB per session store; a file name is 1 to 120 characters. Files with secret-like names, dot files and dot folders (except `.herdr-team/reports/`) are refused; a later file with the same name replaces the earlier one inside the same hand-in, never a whole old version.
- **One verdict per version and digest.** Approve and Request changes are fixed to the version and digest you opened; once a newer version exists the approve button says "A newer version exists. Review that one." and is off, and while the agent is still working changes are refused ("Still working…"). An approval on an older digest does not count for a newer version.
- **Request changes** records the verdict and creates at most **one** rework assignment at a time. A `changes` verdict of an independent reviewer starts nothing by itself.
- **Request review:** offered when an independent reviewer is configured and the newest version has no review; one review per version. A reviewer fixed at creation who can still review is the only choice; if that reviewer has left, is the author of the version or cannot take work, the server accepts the lead or another active teammate who is not the worker of the version. If the chosen reviewer was removed later or their queue is full, the assignment stays **In review** without a reason on screen. One unreadable line in the work records keeps automatic reviews off until it is gone.
- **A file that is gone** keeps its place in the record; the viewer says "File no longer available." and offers no Download link.
- **Shown text is shortened at 512 KiB** with a download for the whole file; the viewer shows the newest version first and the library pages newest first. A report copied late from a finished assignment says "Copied on <when>, may differ from what was reported".
- **Filters:** `From` and file type run over the loaded pages only (the page labels this); the other filters run on the server. Leaving the library drops older pages: Back shows the newest page again. Search covers title, mission title, agent name and role, and file names, at most 200 characters.
- **Only approvals made from this browser login appear in a version's review history**; another owner's approvals are not in that list.
- **A stopped session** shows the empty page instead of the library; a running or disconnected session with the records loaded shows the library.

**Not tried yet**

- Real artifact bytes and the PDF tab, image deliverables in a browser, and the viewer on a real phone.
- The **library, viewer and review request** against a **real team** with real agents: browser checks used stubbed answers; the e2e tests cover the viewer, request changes, approval, a result without files, missing and no-login artifact, review request and history with the real server and queue CLI in a throwaway session with a fake pi, not a running real team.
- A screen reader and a contrasted theme on the viewer; clicking Approve with a real login and another owner's approval.

## Team room

Feature page: [Team room](Team-room.md).

**Known limits**

- There is **no Error state**: herdr reports none, so an agent whose turn ended in an error shows as Idle or Finished. The drawer's Conversation tab marks such a reply **Reply failed** and shows any recorded text and, when pi's error names a known cause, a fixed reason with the next step (for example **Reply failed: the provider could not be reached. Check that it runs and the network, then send again.**); the provider's own error message is never shown. An already open page from the build just before this update keeps the failed reply as before, without the reason; a tab left open from 0.6.x was not checked.
- **Model switches** in Overview come only from the part of the session file the drawer reads: at most the newest 10 are kept, older ones are dropped, and a cut tail says **Older history not read** (also when no switch is in that read part). The first confirmed model is the baseline, not a switch.
- **Reported models** come from pane tokens that the pi extension writes: only pi agents of host sessions with the extension show **Set to <model>** before a reply. Claude Code panes, container teams and pi agents that have not loaded the extension keep the session-file model as before. Any process of your user that can reach the herdr socket can set a pane's **Set to** value; it is display only and never an input to switching, budgets or quota.
- **Bookmark jump.** A bookmarked row older than the loaded messages opens at the latest messages instead; a jump remounts the drawer, so typed drafts stay and an open reply box closes.
- **A verdict and a review request on a hand-in.** Approve and Request changes are fixed to the version and digest opened; a newer version switches the approve button off ("A newer version exists. Review that one."), and an approval of an older digest no longer counts. An independent reviewer's `changes` verdict starts nothing by itself; a manual review request needs an independent reviewer configured and a newest version with no review. See [Deliverables](Deliverables.md).
- **Active missions and results in the banner** come from the mission records only: the **Active missions** block shows up to 3 missions (needs attention first), and the banner shows **Ready for your review** / **Changes requested** / **Review result** for results awaiting the owner. The old Focus Mode mission line shows only while there are no mission records. A mission is not a `--mission` label.
- **Focus Mode mission line** needs a mission label recorded with `--mission` on an assignment and an assigned, unfinished task carrying it. Queued briefs and unlabelled work do not count.
- **Results and Assignments** in Conversations match only confirmed `DONE <task>` messages to the lead and `BRIEF <task>:` messages from the lead; unconfirmed ones never count.
- **Teams started with `--prefix`** show no message handoffs: the observed messages follow the team prefix, which differs from the session name. Handoffs from the queue log still show.
- An **unnamed agent started by hand** in a team session takes the top card when it finishes (only the lead is meant to).
- Handoffs from messages need the pi session files (the same source and limits as the [Work timeline](Work-timeline.md)); without that data the Live collaboration panel shows only the handoffs of the queue log, and is not there when there is none.
- A task name and a "Waiting for" line exist only when the queue log or a `herdr-queue waiting-for` says so. An agent that forgets to declare or to resume shows no wait, or one that lasts until it works again or 6 hours pass.
- **Dependencies are declared, not detected.** A worker can claim a pane id for `waiting-for` (advisory, like the other queue commands: any process of your user can do the same).
- After a **server restart** a wait the agent already left can show again until the agent next works (the server forgets when the pane last worked); the 6 hour limit still applies.
- An **old browser tab** refuses the queue answer with the new `waits` field until it is reloaded (its queue screen stays empty).
- Faces are fixed art per role and spare faces are chosen by a hash of the name.
- **The phone terminals page has no bottom bar.** It keeps the **☰** button that opens the sidebar drawer; **Home**, **Team**, **Chat**, **Ideas** and **More** are in the bar of the other pages (on Home, and when there is no session, only **Home** and **More**), and on the terminals page you reach the room through the drawer.
- **While the room is open, an alert for the lead can still ring** when the session has no lead pane: the room reports the lead's tab as the one you look at, and without a lead pane there is nothing to report. The same holds when the page is not focused or you did nothing for a minute.
- **A stored `teal` stays in `settings.json` for good** and means Dark; the file is never rewritten for it (see [Settings](Settings-palettes-and-backgrounds.md#good-to-know)).
- An old queue address `#/s/<session>/queue` redirects to the room's queue screen; there is no other queue page any more.
- **Progress bars are self-reported.** A bar appears only when the agent ran `herdr-queue progress`; it is not measured by the relay, goes grey when the last report is older than 15 minutes, and there is no finish-time estimate.
- **Links and pictures in messages.** Web links in agent messages open in a new tab, but not from a folded message, a table cell, the Reply dialog or a one-line preview, and not when the address is refused (see [Team room](Team-room.md#good-to-know)). A bare address with no path at the very end of a message stays text. An attached picture is not shown inline: it appears as its `picture: <path>` text.
- **No copy button over plain `http://`.** The **Copy code** button of a code block in the drawer needs the browser clipboard, which is only available over HTTPS (or localhost).
- **Drafts are lost on reload.** A message draft is kept per agent while the page is open, also over closing the drawer and switching tabs, and is lost when you reload or log out.
- **A draft's uploaded picture can be evicted before a queued assignment starts.** Uploads are kept for **7 days**, and when the store of **64** is full, the oldest file older than **15 minutes** is evicted (see [Attach a picture](Known-limits-and-untested-cases.md#attach-a-picture)). An assignment that waits in the queue or starts days later may therefore point at a removed `picture: <path>` file.
- **Make this an assignment** is offered only for the lead and only with the draft it can see (it never sends a plain message). A draft that answers an open question keeps the button off until the answer line is sent or removed; an unconfirmed send keeps it off until the conversation settles.
- **The decision inbox reads at most 16 sessions.** **All sessions** reads the open session first, then running sessions, then the rest; sessions past 16 are named in one line (`3 more sessions are not read: ...`, at most 8 names then `and n more`) and their questions and results are not shown, though blocked agents of unread running sessions still come from the live trees. Reads happen only while **All sessions** is on screen, one per session at a time, and again when that session's work head moves; there is no timer. The list can move while reads arrive; the 600 ms tap guard covers the scope, the gap lines and the "blocked elsewhere" line.
- **Container sessions** show only their blocked agents (from the live tree): their questions and results are not recorded on the host, so the page says `container session. Only its blocked agents can be read.` A container session with nothing blocked still shows `(?)` on the header link, never an all-clear.
- **Unpaired questions.** A question is listed only when the server names its lead pane and that pane is the live tree's lead. A session whose lead is missing or not running has its open questions counted, not listed: `N open questions cannot be shown, its lead is not there.` A question of another session whose lead is not certain shows **Its lead cannot be reached from here.** with **Open session** and **Already answered**, but no answer buttons; an answer goes only to the recorded pane after the server checks it again. In **This session** the open session's own questions still come from its queue answer.
- **"Not every item is shown" can appear although nothing waiting is missing.** The read marks `more` when records were cut: more than 50 results wait, more than 8 questions in a session, a group with more than 50 parts, or a large finished objective or history cut by the work-log limits. The gap line `not every item is shown. Open the session for the rest.` then appears and the page does not claim an all-clear, even when only old finished work was cut and every waiting item is already listed.
- **Stopped and disconnected sessions** are read too inside the 16-session cap, because their results can still wait. A stopped session's result says "This session is not running. Start it to review the result." and has no **Review result** link. A disconnected or unreadable session is a gap (`its agents cannot be read right now.` or `its records could not be read.` with **Try again**), never an all-clear; after a reconnect the old answers count as loading until they are read again.
- **Hidden sessions and alert ignore.** Sessions in `hideSessions` are never sent to the browser, so they are neither read nor counted. `alertIgnoreSessions` only silences pushes and activity rows; such a session is still in the sidebar and is read by the inbox.
- **Activity Answer and Review links.** `Review (n)` counts only `ready_for_review` results while the inbox also lists `changes_requested` results, so the inbox can show more than n. They open **All sessions** only when more than one session has some, in a running session's room when one is running (a stopped session has no room).
- **Answers are per session.** After a confirmed answer the question is hidden for that session only; **Already answered** closes only that session's question. While any prompt is being sent, the option buttons of the inbox, the request card and the drawer are off.
- **Activity reading position.** The Activity tab keeps your place while it is open; if new events arrive while another tab is open, the position can shift when you come back.
- The model switch list, failed reply rows and bookmark jump were checked in unit tests and browser fixtures, not on a real team.

**Asking the owner** (see [Team room](Team-room.md) and [Worker queue](Worker-queue.md))

- A request is shown only when the lead runs `herdr-queue ask`, or when the lead's last message ends in a question mark. A request that has neither is not seen as one.
- After an **update**, questions of the last 72 hours that were answered in plain words but never cleared can appear again once: tap **Already answered** to close them. Reload browser tabs that were open during the update: an older tab still sends `Answer to <task>: ...` without the id, so the server keeps the question open, and with more than four open questions an old tab refuses the queue answer.
- A plain message, or one typed in the terminal, closes no ask. The lead clears it with `herdr-queue ask --clear`, or you tap **Already answered**. A question ends after **72 hours** at the latest.
- The room shows **at most 8** asks, and drops one that is **older than 72 hours**.
- A **question** alert and a **result** alert are opt-in and off by default (see [Notifications and activity](Notifications-and-activity.md)); the existing alerts for a blocked or finished lead still apply.
- The room recognises the lead by its **missing agent name**: a lead that was given a name by hand is not found, and its request is not shown.

**The moving faces**

- The lights are **tints over the original picture**, not a real glow: the old picture shows through them. Some accessories were never light sources and do not light up.
- At big sizes (the card at the top of the room) you can see the **feathered edges** of the old pictures: the art was drawn for small faces.
- Five of the people (Kit, Pip, Remy, Sable and Scout) have **new open eyes** for the working and waiting looks; the other nine keep the eyes of their first picture.
- Milo has his **own, older set of pictures** (640x512 instead of 512x512). It is scaled so that he is as big as his plain face.
- A change of state **swaps the pictures**: the first time you see a state, the face can pop in for a moment.
- The **bounce of a finished agent** plays every time its card comes back into view, not only when it finishes again.
- The **compact card of a phone** is only 64 pixels wide and still moves: the movement is not switched off for small pictures.
- The pictures are about **2 MB of WebP** and are **fetched per person**: only the people on the screen are loaded.
- The moving faces were checked in a headless browser and by eye, not yet on a real phone.

**Not tried yet**

- The agent drawer with the **on-screen keyboard on a real iPhone**: the message field must stay above the keyboard (checked in a browser with a shrunk viewport, not on a real iPhone keyboard).
- Tab trap and **Esc** in the drawer were checked in code and unit tests, not with a screen reader.
- The disconnected card, and a push tap while the drawer is open, were checked in code only.
- The rule that hides a wait once the agent worked after declaring (`workedAt`) is covered by unit tests only, not against a real herdr.
- The look was checked in a browser at 1440, 820 and 390 px against mock data, not on a real team.
- The **decision inbox** and **Focus Mode** were checked in the code, in unit tests and in a browser against mock data, not on a real team; a real phone was not tried. The blocked entry's **Open live terminal** link was only opened against the fixture panes, not from a real blocked agent in a real terminal, and its bright **Take control** / quiet **Reply** buttons were not checked with a screen reader. The 16-session cap, container records, unpaired questions and the cut `not every item is shown` line are covered by unit and harness tests only; the 360 px light and dark phone check runs in a headless browser on fixture panes.
- The lead's **Make this an assignment** button, its Cancel path and its clearing of the recorded draft were checked in a browser with fixture panes, not on a real team; Cancel with the on-screen keyboard on a real phone was not tried.

## Session order and renaming a tab

Feature page: [Sessions and the pane grid](Sessions-and-the-pane-grid.md).

**Not tried yet**

- Reordering sessions and renaming a [tab](Home.md#tab) on a real phone.
- The iOS keyboard: it must open inside the tap on the pencil, and the check mark must still work after the field was blurred.
- The tab strip scrolled sideways while the rename field is open.
- Double-width characters in herdr's own tab bar.
- A team script that finds its tab by label after a rename.
- The **Working directory** list with more than one directory and with a long path in the browser (unit tests only).

**Good to know**

- herdr itself has no limits for tab names; the 40 character rule and the cleaning of the text belong to the web UI, which is the only filter.
- An older server version drops the saved session order the next time it writes its settings file; the order is then automatic again.

## Teams

Feature page: [New sessions and teams](New-sessions-and-teams.md).

**Not tried yet**

- Starting a real team from a phone (the dialog, the confirm screen, the 30 to 60 second wait).
- The presets and the model picker on a real phone, and a real team start with a changed model and a changed lead model.
- The **saved presets** (save, rename, duplicate, delete, use) on a real team and on a phone; they were checked in the browser against mock data only.
- A live check that the lead really starts on the catalogue's lead model (`--provider` and `--model` after `--name`) with your pi version.
- The senior developer's escalation in practice: it is a rule in the protocol text, not enforced.
- The `crew` layout with four roles.
- The lead's name `<session>.lead` in the real list of pi sessions, and that your pi accepts `--name` for it.
- The real script's `roles --json` under the service's `PATH` (`jq`, `bash` 4.4 or newer, `pi` on `sessionPath`).
- A live check with the real script on a throwaway session.
- A restart of the service in the middle of a team.
- A team in a **container** with real model traffic from many workers through one Claude token, and the first Take control of its many panes. A restart of the service in the middle of a container team does not stop the team: it keeps building inside the container, but the panel of the old session may say "partial" although the team ends up complete (the tree in the sidebar is the truth).
- A dialog closed before it is done: the result panel is lost, the tree is the truth.
- **An unknown lead model fails the whole start.** The lead is started by the server itself with `--provider` and `--model`; if pi does not know that id (for example a `radius/` model on a machine without that provider) the start fails and the new session is removed again. A worker with an unknown model fails alone and the result panel names its role. Not checked live yet.
- **Models.** The picker lists what pi has set up; Relay does not test the providers by itself, so a listed model can still fail when used (the reply and tool tests in setup step 4 or Settings are optional). A hand-written ref is split at the first slash: `anthropic/x` names the `anthropic` provider, so with only an OpenRouter login write `openrouter/anthropic/x`. The thinking level of a role cannot be changed in the dialog. Containers cannot choose models, and with a Relay default chosen (`Use Pi's default` or `Use this model in Relay`) a container team is refused; **Keep the current model mix** keeps containers working. The `relaunch` fallback trusts the model recorded in the team's `state.json` (a pane process could change it; it only reaches the next hand-run `relaunch`).
- **Changing a running agent's model** was checked in unit tests, and the pi extension in a real pi with a stand-in model server; not with a real provider and not on a real team or phone. With a very long home directory path the extension cannot open its socket, and the agent then reads as not having loaded model switching.

## Managing your team

Feature page: [Managing your team](Managing-your-team.md).

The limits of team management, and what has not been tried on a real phone, are on the feature page under **Limits** and **Good to know**.

## Settings, providers and models

Feature page: [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md#providers-and-models).

**Not tried yet**

- The **Providers & models** tab on a real phone, with real provider logins and a real reply or tool test answer. The tests here run against a browser, server and a fake pi.
- The **Sign in** button for a provider in Settings on a real phone. The **Enter API key** and **Disconnect…** screens in a real browser with a real pi (the browser tests use a stand-in pi and temp pi homes); the key helper and its server endpoints were checked with the real pi 1.12.0 in a throwaway home, never against a real provider.
- A real Ollama, LM Studio or vLLM server, a server that needs a key, a LAN or public endpoint, and a container session with a local model. The local journey used a real pi 1.12.0 and a stand-in OpenAI-compatible server on loopback. The startup calls to `pi.dev` and `github.com` were measured there; see [Local models and offline use](Local-models-and-offline.md#what-pi-contacts-at-every-session-start).

**Good to know**

- **Test marks survive a restart.** **Answered in X s**, **Tool call worked** and the failure words come from `~/.config/herdr-webui/provider-marks.json`. A result older than seven days adds **Old result: test again**; **Check again** or **Test** asks for a new one. A refused login is named on the row; provider error text is never shown or logged.
- In Settings an extension provider with no listed models has no **Sign in** button (its package check is only in setup step 4); sign in from pi instead. Custom providers and endpoints never show **Sign in**.
- **Changing the Relay default model** is immediate (`modelDefault`) and does not change pi's own default. Changing away from **Keep the current model mix** first lists saved presets whose open roles would change; **Cancel** leaves the current choice.
- A chosen default that pi no longer lists blocks the start of new sessions or teams; choose another model or **Keep the current model mix**.
- **When herdr resumes a pi whose model or login is gone, pi switches to another provider with one warning line in the pane.** Relay can only show the difference between the configured and the running model (for example **Not the configured model.** on the card and the launch check's **asked for …, runs …**); it cannot stop the switch. Check running sessions after removing a model, a login or a connection.

## Terminals and text size

Feature pages: [Terminals: reading, control and history](Terminals-fill-and-control.md) and [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md#text-size).

**Not tried yet**

- How the text size reads on a real phone, and finger panning in the terminal scroll area on iOS.
- The screen fitting on a **real iPhone or Android phone**: the on-screen keyboard (no resize, cursor row visible), turning the phone while typing and the iOS visual viewport were checked in a headless browser with a shrunk viewport and a touch context, not on a real phone keyboard.
- A **herdr terminal UI attached at the same time** as a phone holds the pane: a phone's pane is often taller than the TUI box, so its bottom rows with pi's input line may not be visible there; it was measured and reasoned about, not tried on a real phone.
- The text scaling of the operating system on top of the setting.
- The **Extra large** layout on a small phone.

**Good to know**

- The [journal](Home.md#journal) line of a take control carries `size_source`: `pty` (the real size), `applied` (the last size the server applied) or `estimate` (the layout). A size lease carries `fit: 1`; it can never type.
- A waiting device does not retry on a timer: it asks again when the pane is free or when its owner uses it (at most once per second). A device that pressed Take control is left alone; another device's size ask gets "Another browser controls this pane." and Take over.
- After an update, reload open desktop tabs: an older tab asks with a plain Take control, which an upgraded server treats as Take control and which blocks a phone's size until the tab is reloaded or hidden.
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
- The git guard checks nested repositories, wrong-case `.GIT` folders, links into `.git` and bare layouts at every start and stop, not while the container runs; a project tree over 1,000,000 entries or 20 seconds of walking is refused rather than partially checked. During an active run a host `git status` still enters nested repositories ([Residual risks](Container-sessions-network-and-security.md#residual-risks)).

## Settings and backgrounds

Feature page: [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md).

**Not tried yet**

- A picture from an iPhone through the picker: a pick from the Photos library is usually converted to JPEG, a pick from Files may pass HEIC.
- A very big iPhone photo (for example 48 megapixels, about 190 MB decoded): decode time and memory on the phone.
- How readable a real photo is under each picture strength (the contrast test proves the numbers for a white picture, not for yours).
- Scrolling smoothness on a phone with a picture behind the terminals.
- How the four presets look next to each page palette (Auto, Light, Dark, High contrast); the terminals stay dark in all of them.
- Firefox and WebKit (the automated tests run Chromium only).
- The look of the size hint (the row and column chip at the bottom of a pane) over a picture.
- The look of **Robot animation** Off and Calm and of **Long messages** Expanded on a real phone.
- The profile crop on a real phone (pinch and drag, and the keyboard beside the search toolbar).

**Good to know**

- **Your profile picture** is cut and shrunk in the browser: a square JPEG of 128 to 512 px, at most 200 KiB. The server's own limit is looser (a JPEG up to 512 KiB, sides 16 to 2048 px) and holds for any signed-in client. A small file that decodes into a huge picture can still exhaust the owner's own tab while it decodes.
- **Avatar and background uploads share 6 per minute** per login (2 per second). A seventh upload within a minute fails and the status line says "The upload failed. Try again in a few minutes." A picture (a background or your avatar) stays in the browser's private cache after logout.
- If the server cannot write `settings.json`, the journal says `settings_write_failed`, and `settings_write_recovered` when the disk works again.
- The installed app's splash screen and window colour come from the web manifest, which cannot follow a palette: they are the light colour. With Dark, High contrast, or Auto on a dark device the splash shows light for a moment on launch; the page itself and the browser bar follow your palette.
- A settings file that never stored a palette used to open in the old dark teal look; it now follows the device (Auto), so a device in light mode shows the light look. A stored Teal or Graphite is read as Dark.
- **Robot animation** and **Long messages** are stored only in this browser (`hw.anim`, `hw.longmessages`); clearing site data returns them to **Full** and **Folded**. **Long messages** applies to the agent drawer's Conversation tab and the Conversations page, and **Show all** and **Show less** still work. Robot animation removes motion in CSS only, so the system's reduced motion setting still wins.
- An older app or service that does not know the `decisionAlerts` setting drops that key when it saves any setting, so after the next upgrade both opt-in alert switches are off again. Check **Alert when the lead asks a question** and **Alert when a result needs approval** in **Settings > Alerts**.

## Diagnostics

Feature page: [Diagnostics](Diagnostics.md).

**Not tried yet**

- The verdict and the disk row on a machine with many separate filesystems (the unit tests use two fakes only).
- The tab on a Windows or macOS host (the service is written for one Linux host; the disk and load readings are Linux-shaped).
- The **Problems now** heading and clear line, the OpenAI row and the Worker queue row in the browser beyond fixtures (unit tests and mock data only).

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
- **Problems now** is the current state, not history: the browser keeps no problem history, and there is no communication-health row. It reads loaded session state and the selected session's queue answer only, and its Worker queue row is absent when that answer is not readable.

## Today by session

**Not tested**

- The row against a very large real history (hundreds of files over many gigabytes): the caps and the incremental reader are covered by unit tests with generated files only.
- The shares on a real phone, and with sessions whose panes work in many different folders at once.
- The **Weekly** trend toggle in the browser and a trend over more than one day (unit tests only).
- Replies without a usable price on a real provider run: the counting is covered by unit tests and by a browser fixture with planted session files.

**Good to know**

- The amount is **pi's estimate at API prices**, not a bill. A Claude subscription costs you a flat fee, so a high share means "used the most quota", not "cost the most money".
- A reply without a usable price is counted as **N replies: price unknown** and never as **$0.00**; a day of only unpriced replies shows **Price unknown** instead of an amount.
- A reply is attributed to the **folder of its file**, not to the model or agent that wrote it. Two sessions with panes in the same folder share one row.
- **Container sessions, other machines, and asynchronous subagent runs without a parent file** are not counted. Their spend shows nothing, or lands in *Other* when it is written under a host folder.
- A file rewritten **in place** with the same or a larger size (pi appends, so this is rare) is not noticed until its size shrinks or the day changes.
- A file whose first line is not a valid pi header is **ignored for the rest of the day**, even if valid lines are appended later.
- After a restart, or at local midnight, the scan starts from zero: the first answer may take a moment on a large history.
- *Incomplete* is shown when a limit was hit (300 files, 20 000 directory entries, a reply line over 1 MiB; long tool output no longer counts) and stays shown while the missing dollars are missing.
- **By provider and by model** use only replies that recorded both a provider and a model. A bar holds at most 16 provider/model pairs; pairs past that and work without both stay in **Unattributed**, together with rounding. The named rows and Unattributed make up the bar total; a remainder under a fraction of a cent is rounding noise and no row. Provider and model ids are recorded text shown as written.
- **Trend** puts a work stretch on the day it started (local time; weeks start on Monday), so a stretch that began before the range can add a bucket before it. A bucket only partly in the range or still running is marked **part**. At most 70 buckets are drawn.

## Spend limits

Feature page: [Spend limits](Spend-limits.md).

**Good to know**

- The amount is pi's list-price estimate, not a bill. A long model call can overshoot the limit, because a pause only holds the **next** turn.
- **A reply without a usable price cannot be bounded by a limit.** It is counted as price unknown, a row with no priced spend says **No cost recorded** instead of **$0.00**, and the limit cannot pause a session whose replies all have no price.
- Spend is counted from the moment the guard is installed and the pi is restarted, so the first month **under-counts**. Sub-agent runs count only if they carry the marker (not yet confirmed on a real run). Container sessions are not supported.
- If the server is down for 10 minutes the state file is stale and nothing is held. Replies stamped more than 5 minutes in the future are skipped.
- A limit raised while the server is down, followed by a permanently incomplete read, keeps the old pause until **Continue without limit this month** or the 1st of the month. A raise saved before the first budget evaluation after a server restart is not seen as a raise either (an open tab can still show an answer from before the restart): the old alert marks stay, so no alert fires at the new limit, and with an incomplete read the pause stays and the status line names the spend and the limit as the reason. It errs on the safe side: no overspend.
- **Raise limit and resume** is off while the usage read is in progress, needs an amount above both the spend and the current limit, and is saved from the form's button only (**Cancel** and **Escape** close without saving). **Re-enable limit** and **Continue without limit this month** change the setting at once; the state file follows on the next budget update (up to 30 seconds), and the guard re-reads the state file at each agent's next turn, so a turn already running is not cut.
- The pause is a courtesy brake: an agent of the same user can edit the state file or the installed extension. A second herdr-webui instance that shares the cache folder overwrites the state file of the first.
- There is no check that the budget wiring in `main.ts` is started (no seam for a test): the end-to-end test is the proof.

**Not tried yet**

- The real push alert at 80 % and at 100 % on a phone, and a real paused agent (the live check with the installer on the real home).
- Whether the runs of pi's sub-agents carry the marker.
- The raised-limit, re-enable and continue forms on a real phone with the on-screen keyboard and with a screen reader (the browser e2e uses a headless Chromium at desktop width for these forms).
- The "Saved, but still paused" line and the 5-second "not confirmed yet" line in a browser (the decision is in unit tests only).
- A limit against a real model or provider that records no price (unit and planted-file browser fixtures only).

## Team conversations

Feature page: [Team room](Team-room.md#how-to-use-it).

**Known limits**

- **The session file must be yours and not world-writable** (a group-writable file, as a umask of 0002 makes, is read; the file must also be a plain file with one link, inside your own `~/.pi/agent/sessions`). A file that fails these checks shows no conversation and no messages, without an error.
- **Pi agents of host sessions only.** A Claude Code pane, any other agent kind and a container session show "No conversation available for this agent" and "No message feed". A message a pi agent sent to such an agent still shows as a sent row.
- **"Confirmed" is not authentication.** It means the sender's session file and the receiver's session file agree. A process of your user can write both files, so a forged pair would also show as confirmed. A message that only the receiver's file knows (for example one forged into a file) is shown as **unconfirmed**, without the sender's face, and never becomes a card line.
- **Names are claims.** A message names its sender and receiver as `<session>.<role>`; the relay maps a role to an agent pane only when exactly one agent of the session has that role name (an unnamed agent counts as `lead`). Two agents with the same role name, or a team started with another prefix, show the raw name and no face. For example, a lead plus a second unnamed helper pi in the same session are two `lead` panes: neither is matched, so no card shows message lines.
- **Messages in flight are invisible.** A message appears when the receiver's file records it, or when the sender's file records it as sent. One that was sent and has not been read yet shows only as "sent" (or not at all).
- **After a restart or `/new` an entry can fall from confirmed to unconfirmed.** The feed is built in memory: after a server restart it re-reads at most the last 64 MiB of each session file, and the files of a sender that started a new session with `/new` are kept for ten minutes without a viewer and for the life of the pane otherwise; once they are gone the receiver's half stays, as unconfirmed. The same happens when an agent's pane is closed.
- **The feed covers 24 hours and 200 messages**, newest kept; the lead's latest message to an agent (the source of its Current task title) counts for 12 hours. A message longer than 4000 characters is cut (the text says so).
- **`/new` starts a new thread.** The conversation shows the agent's current session file only: after `/new` or a compaction the earlier part is no longer shown. It first shows the newest 60 entries. **Load earlier messages** loads an older page; the drawer keeps at most 600 messages and then says "Only the latest 600 messages are kept here". At the start of the file it says "No earlier messages available"; a failed page says "Could not load earlier messages" and the button can be tried again.
- **Long lines.** A line over 1 MiB in a session file is skipped. A single final line larger than the 4 MiB thread read leaves no entries (the drawer then shows the last message or "No conversation yet"). An older-message page reads at most the last 16 MiB of the file.
- **The thread is the agent's own record.** An agent can write lines of any kind into its own session file, including lines that look like your prompts; a message in the thread gets a face only when the feed confirms exactly that text (see above). An incoming message with no feed entry while the feed is available is tagged **not checked**; a repeated or differing one is tagged **unconfirmed**.
- **At most 32 agents per session** are read for the feed (the lead first, then the others by pane number); the rest have no feed entries and no card lines.
- **After a server restart** the first answers can lack messages until the feed has read every file (the first read goes up to 64 MiB per file in total budget); they appear on a later poll, and unconfirmed rows are held back until then.
- **Prompts from the terminal and from the room look the same** in the thread.
- **A session file claimed by two agents** (both report the same path) gives neither of them a task title or a message in the feed, but each drawer still shows that file's conversation, because the thread is read by path. It is read-only and shows only what the file holds.
- **The lead's own card has no message lines** in this version.
- **Tool calls are shown by name and one short line only** (the file for read, edit and write, the first 120 characters of a bash command); results are never shown.
- **Cost:** the open room polls the feed every 5 seconds and an open thread every 2 seconds while the page is visible. The server answers from a short cache and caps the work (at most two feed requests and four thread requests being answered at a time for the whole server, and older-message pages one at a time; feed scans themselves run one after the other); a refused poll is retried quietly and shows no error.
- Invisible format characters (zero-width characters, tag characters, bidirectional controls, Hangul fillers) are removed from the text; variation selectors are not, and are harmless as text.

- **Long messages fold.** In the Conversation tab an inter-agent message over 12 lines or 900 characters is folded until **Show all**; a tool call group opens on a tap. Your messages and the agent's replies are cut at 24,000 characters, messages between agents at 4000; text cut by the server says "… (cut)". The Messages page folds a long row until **Show all**. The 600 messages the drawer keeps are counted, not measured: after many very long replies and many **Load earlier messages** the page can get slow.
- **Markdown is a small subset** (bold, italic, strikethrough, inline code, fenced code, lists to three levels, quotes, headings, a rule, tables up to 12 columns and 200 rows). Images and HTML stay text; only `http` and `https` links are clickable, and a link shows its real address. Text with more than 1200 blocks, or nesting deeper than the limits, shows the rest as plain text. The "Show all" estimate was made for plain text; a long list can show a button a little early or late, and in the Reply dialog a short message can scroll by a few pixels.

**Recent activity**

- **Pi agents of host sessions only**, counted from each agent's own session file: a file that is not yours, is world-writable, or is claimed by two agents gives no numbers ("No activity data for this agent"). A Claude Code pane or a container session has none.
- **Last 24 hours only**: the bars show the last two hours in ten-minute steps, the 24-hour numbers are totals; an older day is not shown. Times are drawn in the browser's time zone, counted by the server clock.
- **Actions are tool calls and replies.** They say how busy an agent was, not whether it succeeded. The summary words come from the tool names only and count calls, not files ("Read once" / "Read N times", "Edited once" / "Edited N times", "Ran 1 command" / "Ran N commands", "Searched" / "Searched N times", anything else as "Used <tool>"); the most frequent kind in the last 30 minutes of the latest tool call wins.
- **After a server restart** the first polls can show fewer actions until the files were read again (up to 64 MiB per file in total budget); the bars fill in over a few polls. At most 32 agents per session are read; up to 4000 recent actions per agent are kept. With more than 4000 actions in 24 h the numbers count from the oldest kept action and the card says so.
- The numbers are the agent's own record: a process of your user can write the file and make an agent look busy.
- The bars and numbers are in the drawer's **Activity** tab; a working card only says what was seen last. Cost: the open room asks every 5 seconds; the server answers from a 2-second cache and allows two reads at a time.

**Not tried yet**

- Against a long-running real team over days (the feed was checked with planted session files in the end-to-end tests and with the maintainer's own session file read-only).
- The behaviour of the thread after a `/new` or a compaction in a real running pi.
- The agent drawer on the Conversation tab with the on-screen keyboard on a real iPhone.
- Screen readers on the thread and the messages list.

## The last message in the Reply dialog

- Only pi panes of host sessions have it. A Claude Code pane or a container session shows no block.
- A turn with no text of its own shows nothing (if its last step was a tool call, the text written before it shows), and so does a turn whose only text was pushed out of the last 1 MiB of the session file by a very large tool result or a single line over 1 MiB.
- It is read when the dialog opens and once more when the agent turns idle or done (and only if that happens at least 1.5 seconds after opening). It does not poll.
- While a turn that a message woke up has not written its first message yet, the previous text still shows.
- The age in the label ("3 min ago") is computed when the dialog draws and does not tick while it stays open.
- If herdr restarts while the dialog is open the block can disappear, and it comes back when the dialog is reopened.
- The collapsed block opens at the end of the text and scrolls inside its box; how that looks on a real iPhone is not tried.
- Zero-width and invisible "tag" characters in the agent's text are not removed (the escape byte and bidirectional controls are).
- The file-owner check, the `/proc` re-check and the closing of the file are not covered by a test of their own.
- Not tried by the maintainer: the block on a real phone with the on-screen keyboard open.

## Agent API

Feature page: [Agent API](Agent-API.md).

**Not tried yet**

- A real assistant product: pi 1.12.0 started the MCP adapter and listed its five tools, but never called one (that needs a model).
- A real TLS proxy or WireGuard hop: the TLS proxy was a loopback stand-in, and nothing was tried live.
- A real phone: the pages were checked in a headless browser at phone and desktop widths.
- A rollback with remote sign-in set up: the rollback was run against 0.6.5 without it.
- Real agents: the browser journeys ran a real throwaway herdr server with scripted agents; the server tests use a stand-in for herdr; crashes were simulated with fresh objects over the same files.

**Good to know**

- **No protection against programs running as your own user**, including the agents in host sessions. Such a process can read Relay's files, write queue lines or integration and request records, type into the lead without Relay and read a credential stored on this computer.
- A stolen browser login can approve requests, release or withdraw files, switch Integrations or remote sign-in off, revoke or narrow an assistant and remove a registered client; it cannot turn them on or create, widen or rotate an assistant.
- Whoever knows a client ID can block remote sign-in for 10 minutes; your normal login is not affected. A flood of sign-in attempts needs a limit at your own proxy.
- You can release a file without opening its preview; then nothing warns you about hidden characters.
- Work you **Assign again** keeps the outside mark, but its files cannot be released to the assistant's request.
- Queue rows written without the outside mark's data show no `from <assistant>` label.
- Development-only `npm audit` advisories that were already there remain.

## See also

- [Troubleshooting](Troubleshooting.md)
- [FAQ](FAQ.md)
- [Security model](Security-model.md)
