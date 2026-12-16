# Work timeline: who worked when, and who handed work to whom [lc54]

Status: built (v2, architect builder check: READY WITH FIXES, 0 P0, 7 P1, 6 P2, all taken). Size: a project.

## Intent and why

After an overnight team run the owner wants to see "where did the night go": which agents worked when, what ran in parallel, who handed work to whom. The Activity feed answers a different question (one row per alert) and the owner never used it. Inspired by the Work Timeline of another agent product (a Gantt chart drawn after the fact: lanes = actors, bars = work periods, one shared time axis, connectors for handoffs). herdr-webui gets the same reading surface, built from what is already on the host.

## Decisions by the owner (this conversation)

- The Timeline REPLACES the Activity feed screen ("it does not get too crowded"). The alert log underneath stays but out of sight (the app icon badge and the push logic must keep working).
- Source: the pi session files (approach A, below), not a new recording file. Handoffs from the agents' `intercom send` calls.

## Goals

- A **Timeline** page (`#/timeline`) in the slot of the Activity feed: one lane per agent, grouped by herdr session, bars for work periods, connector lines for handoffs, small markers where the lead needed the owner, a Now marker.
- Range chips **Today / 7 days / 30 days**; horizontal scroll and zoom buttons; usable on a phone.
- A tap on a bar opens a small card: from to, duration, replies, cost, model, delegated or not.
- It works for the past, immediately: days before this feature, sessions that no longer exist, times the web UI was down.

## Non-goals / anti-goals

- No live following of one agent, no event ledger (History and the panes do that), no custom date range, no minimap, no timeline of non-pi programs, no subagent child runs as their own lanes (their work sits inside the parent's bar), no budgets or alerts, no editing.
- Anti-goals: a scan that slows the server as the sessions folder grows; a chart that lies silently (a capped scan must say "incomplete"); a reader a hostile file can steer; anything from a file's text reaching the page except validated names and numbers.

## Facts verified in real files (lead, this session)

- `~/.pi/agent/sessions/<dir>/<time>_<id>.jsonl`. Line 1 `{"type":"session","timestamp","cwd"}` (forks add `parentSession`). A `session_info` entry carries `name`, for team agents `<herdr session>.<role>` (`herdr-relay.lead`, `famplan.backend`; older ones plain `architect`).
- Entries have an outer ISO `timestamp`: `message` with `role` `user` / `assistant` / `toolResult`, `custom` and `custom_message`. An assistant message has `stopReason` (seen: `toolUse`, `stop`, `aborted`, `error`) and `usage.cost.total`.
- Handoffs: `{"type":"custom","customType":"intercom_sent","data":{"to","messageId","timestamp"}}` in the sender's file; `{"type":"custom_message","customType":"intercom_message","details":{"from":{"name","herdrPaneId",...},"message":{"id",...}}}` in the receiver's. `data.messageId` equals `details.message.id` (1901 of 1921 sends in one project had a receiver entry).
- The activity store (kept) holds `blocked` / `finished` rows with `ts`, `session`, `pane`; the ring keeps the last 500 rows.
- The lc50 scanner (`src/server/usagetoday.ts`) already has the hardened, incremental, capped reading rules for these files.

## Approaches

1. **Rebuild from the pi session files (chosen, the owner agreed).** No new stored data, works for the past, reuses the lc50 reading rules. Trade-off: pi agents only; bar edges are only as exact as message times.
2. Record herdr's live pane states in a new file. Exact edges and a "waiting" colour, but empty history on day one and a new file with retention and privacy rules.
3. Both. Most work; only if (1) proves too coarse.

## Design

### Server: `src/server/worktimeline.ts` (new), the scanner

- **Shared reader (P1-5):** the hardened walk and the chunk/line reader are EXTRACTED from `usagetoday.ts` into one shared module (`src/server/pisessionread.ts`) that both use; no copy. Rules unchanged: `O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, fstat on the same fd, lstat only, server uid only, realpath inside the real root, 4 MiB chunks, never throws, no path or error text out. The timeline keeps its OWN per-file state (usagetoday clears at midnight; the timeline keeps 31 days and prunes older files).
- **Walk depth 2 only:** `root/<dir>/*.jsonl`. Subagent directories (`run-N`, `forks`) are never entered, so they cost no cap. Files modified at or after the longest range start minus one minute (31 days) are read. At most 300 files (more sets `partial`). **Fork files:** entries older than the header timestamp are ignored when `parentSession` is present.
- **Cost control (P1-6):** the loop yields per chunk (not only per file); a per-scan byte budget (64 MiB; the rest continues on the next scan and the answer says "still reading"); a cold scan never blocks the event loop. State is ONE set for all three ranges (the range only filters the answer). Per file only the folded periods plus the one open period are kept (not a point list). A cheap line prefilter runs before `JSON.parse` (only lines containing `"type":"message"`, `"intercom_sent"`, `"intercom_message"` or `"session_info"`). A line over 1 MiB is skipped and COUNTED (a counter, not a sticky flag): `partial` is set only for the caps, the byte budget and an unreadable file, never for one skipped line.
- **Incremental:** per file `(dev, ino)` plus size; appended bytes only up to the last `\n`; one scan in flight; a 5 s result cache.
- **What a line contributes:** only `message` (roles `user`, `assistant`, `toolResult`), the two intercom entries and `session_info`. Compaction and everything else are ignored.
- **Work period rule, a two-state machine (P1-4; constants named in the file):** pi writes an assistant entry when the reply ENDS, so the model's own time shows as a gap after the point that started it. State is **busy** after a `user`, `toolResult` or `intercom_message` entry or an assistant entry with `stopReason: "toolUse"`; it may last up to `BUSY_GAP_MS` (30 min) before the next entry. State is **idle** after an assistant entry with `stopReason` `stop`, `aborted` or `error`; a next entry within `IDLE_GAP_MS` (3 min) continues the same period, a later one starts a new period. Parallel tool calls, steering messages typed during a run and compaction entries then fall out correctly. A period is **delegated** when its first entry is an `intercom_message`, **cancelled** when its last assistant entry has `stopReason` `aborted` or `error`. Periods under 2 s are drawn at a minimum width, never dropped. A bar ends at the last entry of its period.
- **Lanes and groups (P1-7):** lane key = the last `session_info.name` of the file, valid only as `^[A-Za-z0-9._-]{1,64}$`. **Split at the LAST dot**: group = the text before it (a name like `my.proj.lead` has group `my.proj`), role = after it. A name without a dot (older `architect`) has role = the name and its group comes from the cwd like an unnamed file. The group is the team prefix, which is usually but not always the herdr session name (`--prefix` overrides it). Files of the same name merge into one lane (overlapping periods merge). **Unnamed pi** (no valid name): lane `pi`, group = the full `cwd` shown as its last path part, flagged `plain` so it never merges into a team group of the same label. Names are same-uid labels, never an identity; they reach the page only as validated text, links are routes only. Container agents write their files elsewhere and are not shown (known limit).
- **Handoffs:** an `intercom_sent` and an `intercom_message` with the same message id (both ids validated `^[A-Za-z0-9-]{1,64}$`, deduplicated first-wins) give one link `{from lane, sent time, to lane, receive time}`. No partner, no link. `data.to` and `details.from` never reach the wire.
- **Alert markers:** from the alert store snapshot (no new file): rows of kind `blocked` or `finished` inside the range. A row carries the herdr session name. The marker goes to the lane with role `lead` whose group equals `row.session`; if there is none it is dropped (decided in the build: the wire has no group-header marks, and a marker on another agent's lane would mislead). Usage and git rows are ignored. Coverage is the last 500 rows, and the page says so.
- **Output caps (P2-1):** at most 60 lanes, 40 000 bars in total (the oldest bars dropped first, GLOBALLY, `partial`), 800 links, the answer under 1 MiB (about 10 000 bars; a cut drops the oldest bars first and a lane left without bars is removed). A bar carries a model only when `TEAM_MODEL_RE` (`shared/team.ts`) accepts it; a period with several models shows the last one.

### Wire

- Client `{ t: "timeline.get", range: "today" | "7d" | "30d" }` only (`hasOnlyKeys`); a malformed one maps to `ref: "timeline.get"` by EXACT name, like `usage.today`. Server `{ t: "timeline", from, to, partial, reading, skipped, lanes: [{ group, role, plain?: true, bars: [{ s, e, n, usd, model?, delegated?: true, cancelled?: true }], marks: [{ ts, kind }] }], links: [{ a, as, b, bs }] }` (`a`/`b` lane indexes, `as`/`bs` times; `reading` = still reading). `from` for `today` is the SERVER's local midnight, otherwise `to` minus 7 or 30 days; the maximum window is 31 days. The page's help says so: ticks are the browser's local time, "Today" starts at the server's midnight. The Now marker uses the client clock (`clock.ts`), never a time from the answer.
- Ask rules like `usage.today`: its own `askWindow("timeline", 4)`, not replayable, behind login, an optional dependency so a server without it answers like `usage.today` does.

### Client

- New: `web/src/timeline.ts` (signal and loop like `usagetoday.ts`: ask when the page opens and when the range changes, refresh every 30 s while visible, stop on hide, 5 s no answer = a skew message), `web/src/timelinelayout.ts` (pure: time to x, lane rows, bar and link geometry, axis ticks, packing of the legend), `web/src/TimelineView.tsx`.
- **Layout:** HTML lane labels in a sticky left column next to an `overflow-x` SVG (an SVG cannot be `position: sticky`); both use ONE shared `ROW_H` constant, pinned by a test. Lanes sit under their group name. A shared axis with local time ticks, the Now marker, a legend (work, delegated, cancelled, needs-you marker, Now). Zoom buttons and a "Now" jump. No `style` attributes (CSP): geometry as SVG attributes, colours by CSS classes. All names are text nodes.
- **Interaction and accessibility (P2-5):** a bar is focusable (`role="button"`, `aria-label` "from to, duration"); tap, click or focus opens the card (no hover: it would not exist on a phone) (from to, duration, replies, cost, model, delegated / cancelled). A visually hidden per-lane list repeats the bars for screen readers. A link end highlights its connector. "Open pane" only when a live pane has `agentName` equal to the lane's role in a session equal to the lane's group, else plain text. On a phone one group at a time (a select), the chart scrolls horizontally.
- **Empty and error states:** "No agent work in this range"; `partial` shows "incomplete"; `reading` shows "still reading, try again in a moment"; no answer shows the skew message of Today by session.

### Replacing the Activity feed screen (what goes, what stays)

- **Goes (client):** `ActivityView.tsx`, `activityview.ts` (+ tests), `cleararm.ts` (its only user is the view; `cleararm.test.ts` too), the feed's `requestList` / `clearActivity` in `activity.ts` and the store hooks that route them (`store.ts` ~296, ~330), `onViewMount` / `onViewUnmount` / `onViewHead` in `badge.ts` and `cursorsOnViewMount` in `cursors.ts` with their tests (`badge.test.ts`, `cursors.test.ts`), the route `#/activity` (an old bookmark opens `#/timeline`; `route.test.ts`, `nav.test.ts`, `bgsettings.ts` `scopeSessionOf` follow), the `activity` kinds in `nav.ts`, `route.ts`, `shellstate.ts`, the sidebar row (now "Timeline"), and **the unread count**: `feedUnread` / `activityCount` come out of `Shell`, `Sidebar`, `TabStrip` and the drawer dot, with the pins in `css.test.ts` (~627-648). Without it the count would climb to 500 (it only resets when the feed view mounts). The Timeline row has no count.
- **E2E:** `tests/e2e/activity.test.ts` is split: the badge cursor, the logout wipe and the no-push cases (a, f, h) are rewritten as `tests/e2e/badge.test.ts` without a view; the feed-only cases are deleted. A new `tests/e2e/timeline.test.ts` plants pi files under the harness home (`h.home/.pi/agent/sessions`, like `usagetoday.test.ts`).
- **Stays, out of sight:** the alert store and file, the recorder, the push logic, `activity.sub` / `activity.head`, the badge cursor and the icon badge (it clears when the app opens: `cursorsOnHead` moves `badgeSeq` while visible, no view needed; a pinned test), the backup entry, the Diagnostics line. The server handlers `activity.list` and `activity.clear` stay with no client user (a documented residual). No push or notification click ever opened `#/activity` (the service worker builds only `#/s/...` routes).

### Docs

README line (and `README.md:19`); `docs/e2e.md` (~398); a new wiki page `Work-timeline.md` (how to read it, the work period rule, what it cannot show), `Notifications-and-activity.md` (the feed is gone, alerts and the badge unchanged, markers), `Security-model.md` (~90), `Known-limits-and-untested-cases.md` (~122-131), `FAQ.md` (~61), `Container-sessions-daily-use.md` (~98, 103, 140), `Home.md` (~50), sidebar link; `Backup-and-restore.md` stays; there are no feed screenshots, new screenshots of the timeline.

## Constraints

- No new dependency; no `style` attributes; every herdr/pi text as a text node; every existing test id that stays is kept.
- Reading rules exactly as `usagetoday.ts` / `conversation.ts`; no path, file text, prompt text or error text ever leaves the server.
- Tests never touch the real home or the real pi folder (temp dirs and fakes); the badge and push tests stay green.
- Backend work runs on GLM 5.3 flash (standing rule), small tasks, independent review, secrev on the scanner.

## Open for the builder (my calls, marked)

`IDLE_GAP_MS` 3 min and `BUSY_GAP_MS` 30 min (tune against real files and show the numbers in the page's help); the exact byte budget and caps; the cache layout; zoom steps; the phone group select. Not verified by the reviewer: whether `pi --name` / `/alias` always writes `session_info` (an unnamed lead falls to the plain-pi lane); real file sizes.

## Known limits (to document)

- pi agents only; bar edges are message times, not process states; a tool run longer than 30 minutes splits a bar.
- Alert markers cover only the last 500 alert rows and only the lead.
- A handoff whose receiver is outside the scan has no connector; two agents with the same name merge into one lane; container agents and subagent runs are not lanes; a lead whose pi session has no name shows as a plain `pi` lane and gets no alert markers.
- Cost is pi's own estimate, as in Today by session.
