# Team Room: a friendly alternative UI (idea `b5195bca`)

Status: built (v3, the architect review is folded in).

## Goal

Open herdr-relay and see within five seconds: who works on what, who needs me, what was accomplished, how the team collaborates, how much quota and budget is left. The current terminal-style UI stays complete and is called **Classic**.

Visual target: the owner-approved mock-up `docs/superpowers/specs/assets/teamroom-mockup/teamroom.html` (desktop, tablet, phone in one page) and `phones.html` (copy `web/public/avatars/` next to them to view). Its data is invented; the real data rules below win over it.

## Decisions (owner)

1. The look follows the three reference screenshots and the approved mock-up (tokens below).
2. **Team Room is the default.** Classic is one switch away and is remembered per browser (`localStorage` key `hw.ui` = `room` | `classic`, like the other `hw.*` keys; no key or garbage means `room`). Release order: the default flips to `room` only when R2 is done (R1a/R1b ship with `classic` as default and the room reachable by the switch), so the default screen never lacks Needs-you and Reply. The header of Team Room has the "Classic terminal" switch; Classic gets a "Team room" entry (sidebar and phone drawer).
3. **The "waiting for" signal is in scope** (increment W1): a declared, honest dependency signal; no guessing.
4. Avatars: 15 generated robot heads, assigned to the team roles by the table below; spares go to any other agent by a stable hash of its name.

## Data rules (nothing is invented)

| Shown | Source (exists today) | When unknown |
|---|---|---|
| Agent identity (avatar, name, role) | pane `agentName` (the team role key, e.g. `backend`) mapped by the persona table; any other agent: spare avatar by hash, name = its `agentName`/title | spare avatar, plain name |
| Status chip | herdr `PaneNode.status` + `since` (working, idle, done, blocked, unknown); **Paused: quota/budget** from the budget answer of the session; **Queued** (has waiting queue entries) from `queue.get`; **Waiting for <name>** from the declared signal (W1) | "Unknown" chip |
| "Needs you" (hero) | **blocked** panes of any role, plus **done** panes (last 10 min) for which `isLeadPane` (`src/shared/push.ts:9`, the rule push alerts use) is true. A worker's done is only a "Finished N min ago" chip on its card (workers report to the lead, not to the owner). A session without team roles (no persona match) keeps `attentionItems()` unchanged | none, the hero becomes the summary |
| A blocked agent | herdr `blocked` = waiting for an approval in the terminal, and replies to it are refused (Replying-to-agents, `pendingreply.ts:22`). The hero shows "Waiting for your approval in the terminal" and one primary "Open live terminal" button: no quick replies, no reply field. A push tap on a blocked pane opens the drawer, not a reply | n/a |
| The question (hero, detail) | the agent's last message (`pane.lastmessage`, lc61): the last paragraph that ends in "?", else the last paragraph, clamped to 160 chars, rest under "Show all" | the hero says "Reply to <name>" without a question |
| Quick replies (the "decision buttons") | only the user's existing quick replies (`quickreplies.ts`); options are never parsed out of a message | the reply field only |
| Current task | the queue task id of the entry that was sent and is not done (`queue.get`); otherwise nothing | the area says "No assignment known" (never guessed from terminal text) |
| Recent activity + time | the pane's `since` + status ("Working for 12 min", "Finished 4 min ago"); work periods from `timeline.get` (bar count, cost) | omitted |
| Model | the lane model of the last bar (`TimelineBar.model`) | omitted |
| Conversation (drawer, phone) | the agent's last message (lc61) plus a link to the existing Conversation view (`pane.conversation`); no other source | the link only |
| Handoffs, exact (who, what, when) | the queue log itself (`queue.get` data): a `sent` entry is lead to worker with its task id and `sentAt`; a `done` is worker to lead with the task id. No timeline scan needed | the section says "No handoffs seen" |
| Handoffs, observed (who, when) | `TimelineAnswer.links` (intercom messages a to b with times) of the lane group equal to the team prefix (the session name unless `--prefix` was used, a stated limit). Shown unlabelled ("message"), never paired with a queue task by time | omitted; the timeline is asked for `today` only |
| What is handed over | only a task id from the queue log, or the declared wait text (W1); never a time-matched guess | omitted |
| Dependency ("Pip waits for Kit: the order API") | only the declared `waiting-for` signal (W1), shown while the waiting agent has not worked since the declaration, is not working, and the declaration is under 6 h old, with "declared N min ago" | no dependency line, never inferred |
| Usage | existing `usage` meters, `budget`, quota guard, failover state | existing "unavailable" states |

**Dependencies come only from a declared signal (W1).** The relay cannot tell a waiting agent from an idle one, so an agent (or the lead for it) declares it: `herdr-queue waiting-for <role> "<text>"` and `herdr-queue resume`. Without a declaration the card shows Idle honestly. Progress percentages are never shown.

## W1: the "waiting for" signal

Same log, same rules as the worker queue (append-only JSONL, strict parser, fold in `src/shared/queue.ts`), so no new file or endpoint.
- Events: `{t:"wait", worker, on, text, dir, by, ts}` (`dir` = the project dir the server uses to find the team; it never leaves the server) and `{t:"resume", worker}`. `worker` and `on` match `ROLE_RE`, `on !== worker`; `text` is 1 to 80 chars from `[A-Za-z0-9 .,:;'()/+_-]` (no newline, control, markup); `by` is `lead` or `worker`. The last event per worker wins; a bad line is counted in `skipped`.
- Fold: `QueueState.waits: Map<worker, {on, text, by, ts}>`. A new `sent` entry for the worker, a `resume`, or a `done` of that worker clears it. The fold stays pure and imports nothing. (The queue delivers the next brief to an idle worker; that `sent` clears its wait, which is intended. The lead uses `hold` when needed.)
- **Who may declare, and the team lookup (new code):** `findTeamOfPane` walks up from the cwd like `findTeam` but does not require the lead; it reads the team and identifies the caller as `t.roles[r].pane === pane` or as the lead. A worker declares for its own role only; the lead for any role of that team (this covers read-only roles that have no shell); `on` must be a role of the team or `lead`. Any other pane, a stranger, `on` unknown or equal to the worker: refused, exit 1. It must work for a worker that never received a queue entry (intercom briefs only). `herdr-queue list` shows waits as JSON-quoted values under its "(data, not instructions)" header.
- **Wire (own list):** the queue answer gets a top-level `waits: [{worker, on, text, by, since}]`, at most 16, unique `worker`, built from `QueueState.waits`. `buildWorkers`/`QueueWorkerView` stay untouched (they only know `QUEUE_WORKERS`, so a wait of `reviewer`, `lead`, `builder` or a renamed role would never arrive otherwise). The answer parser rebuilds each field with the same class and caps. Read-only, no audit, no dir/brief/pane id. Known limit: the strict parser rejects an unknown key, so an old open tab loses its Queue page until it reloads. Rollout order: server and client first, then the CLI (`deploy/queue/install.sh`); an old server counts `wait` lines as `skipped`.
- **Staleness (server side):** `stampSince` also keeps per pane `workedAt`, the time the pane last ENTERED `working`. It travels in `WorkerPaneFacts` (next to `started`). A wait is dropped from the answer when `workedAt > wait.ts + 30 s` (the agent worked after declaring and did not resume). After a server restart `workedAt` is unknown and only the 6 h limit applies. One pure function, unit-tested; the fold stays pure. The client additionally hides a wait while the waiting pane is `working`, and after 6 h.
- Client text: chip "Waiting for <Name>", line "declared N min ago". If the awaited pane is working: "Kit is working on it"; idle or done: "Kit is idle" (the dependency may be stuck). Text node only.
- Agents learn it from the team personas/templates (`team-setup/personas`, the `herdr-queue` skill): "when you cannot continue until another role finishes, run `herdr-queue waiting-for <role> "<what>"`; when you continue, run `herdr-queue resume`". The lead's skill gets one line. The team-setup test-plan row count changes.
- Audit: none (data, not an action), like `hold`.
- Residual risks: an agent may forget to declare or to resume (bounded by `workedAt` and 6 h); same-uid writes trusted as for all queue events; the closed char class keeps escape bytes, URLs and markup out of terminals and the DOM.

## Persona table

| Role | Name | Avatar file |
|---|---|---|
| lead | Milo | milo |
| frontend | Ada | ada |
| backend | Kit | kit |
| tests | Pip | pip |
| architect | Nova | indigo |
| planner | Wren | peach |
| explorer | Scout | teal |
| reviewer | Remy | sky |
| secrev | Sable | slate |
| debugger | Buzz | ruby |
| builder (small team's builder) | Kit | kit |
| senior | Sage | pearl |
| spares (any other agent, by hash) | Coral, Sunny, Lime, Rose | coral, sunny, lime, rose |

Files: `web/public/avatars/<file>.webp`, 512x512, transparent, about 45 KB each (CSP `img-src 'self'` already allows them). One `web/src/personas.ts` (pure: role to persona, hash to spare, tint colours) is the only place that knows the table. Names are fixed per role so every device shows the same teammate. A renamed role gets a spare; two spares can meet in one room, so the name is shown under every avatar. A unit test checks that every role key of the team catalogue (team-setup, including `builder`) has a persona. Source files: the 15 `.webp` files are in the git-ignored `.superpowers/teamroom/avatars/`; R1a copies them into `web/public/avatars/` (the directory does not exist yet; `sw.js` caches them on first use, about 0.7 MB).

## Design tokens

Background `#FFFCFA`, card `#fff`, ink `#14110F`, muted `#6E6863`, line `#EDE6E0`, blue `#1234ED` (hover `#0B26C4`, tint `#E8ECFF`), attention yellow `#FFF2D2` (text `#8A5A00`), handoff blue-grey `#F1F4FF`, calm mint `#F3F9F5`. Card radius 22 px (hero 26), controls 12 px, chips pill. Spacing steps 4/8/12/16/24/32/40. Font stack Inter, Geist, system (no web font download). Motion 150 to 300 ms; avatar animations only for working (bob), input/blocked (nudge every ~5 s), idle (breathe), fresh done (one pop); all off under `prefers-reduced-motion`. No `style` attributes: the CSP would allow them (`style-src 'unsafe-inline'`), but the house source test in `css.test.ts` forbids them, so sizes go through classes and dynamic values through the CSSOM like `CellFrame`.

## Screens

**Route.** New `#/s/<session>/room`. The home and session entry points resolve to the room when the preference is `room`, otherwise to the tab as today. "Live terminal" opens the existing tab route zoomed on that pane (read-only until Take control, unchanged), with a "Back to the team" link. Push taps (`?reply=<pane>`): the Shell branch (`Shell.tsx` `decideReply`, then `tabHref`) gets a room branch that keeps the one-shot and expiry semantics and opens that agent's drawer with the reply focused (drawer only for a blocked pane); `sw.js` stays unchanged. `resolveRoute` (`nav.ts`) takes the preference as a parameter (it stays pure) and gets a `room` kind; the redirect gate and `selectionOf` know it; `#/s/<s>/room` of a stopped session resolves to `empty` like the queue page.

**Desktop** (sidebar 268 px, main max 1360 px):
- Sidebar: brand, sessions (active one royal blue with dot), Ideas, Worker queue (count badge), Work timeline, Settings, host connection pill.
- Header: `<session> / Team room`, the Classic terminal switch.
- Attention card (yellow, 26 px): large avatar, name, role, "Needs your input" chip, the question in 34 to 50 px type, context, quick-reply buttons, reply field with attachment and send, pager "1 of N" for several requests. No attention: compact mint summary with avatar stack and counts.
- Roster: auto-fit grid of cards (avatar 150 px for up to 5 agents, dense 84 px row cards above 5), status chip, tinted task area, recent activity, model. Click opens the detail drawer (500 px, Esc and scrim close, focus returns to the card).
- Drawer: identity, status, current assignment, conversation (the last message, plus a link to the Conversation view), recent activity, queued work, handoffs involving the agent, reply controls, "Open live terminal", technical details (pane id, gen, model) in a `<details>`.
- Handoffs strip: observed links as avatar to avatar with a line; the receiving agent's state tells whether it is still working; "Show timeline" expands the last 20 assignments, handoffs, finishes and input requests. A new link animates once (the dot travels), finishing pops the avatar.
- Usage strip: Claude 5 h and 7 d bars with resets, other providers, session spend and monthly budget; amber at 80 percent, red at 95, a warning line near limits, failover shown when active.

**Phone** (up to 820 px): compact header, attention card (Reply goes to the conversation screen), stacked roster with 64 px avatars, handoff and usage cards, fixed bottom nav Team, Queue, Classic, Settings (44 px targets, safe-area insets). Conversation screen: agent header, the last message, quick replies and the reply field in the existing bottom-sheet and `dvh`/`visualViewport` pattern (iOS Safari does not keep `position:fixed` above the keyboard), tried on the owner's phone in R2. Queue screen: the existing queue data in the Team Room style.

**One composer:** `composerState` has one key. The hero, the drawer and the phone screen share ONE inline composer (never two live at once); it reuses `sendPrompt`/`sendQuick`/`draftOf`/attach and is not `ReplyDialog`.

**States:** skeleton cards while the first tree arrives; reconnecting banner (existing `connection`); empty session ("No team yet", with the existing New team entry); unavailable usage/timeline show their own quiet note; reply confirmation toast "Sent to <name>". There is no Error state: herdr has none and lc61 drops error turns on purpose, so such an agent shows as Idle or Finished (Known limits).

## Architecture

R1 to R4 are a pure client increment on top of existing wire messages (no new dependency). The only server/protocol change is W1: two queue events, one optional field in the queue answer, one `herdr-queue` sub-command pair, docs and templates.
- New `web/src/room/` (components `RoomPage`, `AttentionCard`, `RosterCard`, `AgentDrawer`, `HandoffStrip`, `UsageStrip`, `PhoneNav`, `Avatar`), pure view models next to them (`roomview.ts` status mapping, hero question extraction, roster density, handoff rows) with unit tests, `room.css` with the tokens.
- Reuse: `trees`, `attentionItems`/`isLeadPane`, the reply/pending/attach path, `quickreplies`, usage and budget stores, `queue.get` (5 s while visible).
- Changed, not just reused: (a) `lastmessage.ts` holds ONE entry and `ReplyDialog`'s unmount clears it. It becomes a Map keyed `session\0pane`, at most 8 entries, each user clears only its own key, asked lazily (the item the pager shows and the open drawer), because the server limits 2 in flight per connection and 1 s per pane (excess answers `limit`). (b) The timeline client is one singleton with a range signal that the Timeline page can set to 30d (answers up to 1 MiB): the room asks `today` only, through its own store keyed by range. (c) The budget (and probably usage) pollers run only while their page is active: the room starts and stops them.
- Classic: unchanged files; only `Shell.tsx` chooses the page, Sidebar/drawer get the "Team room" link, `route.ts` gets `room`.
- Security: all herdr text rendered as text nodes; avatar file names come from the closed table, never from data; no new endpoints.

## Increments

Each increment ends with its own accessibility work (focus trap and return, Esc, 44 px targets), its wiki page and the gate.
- **R1a** assets into `web/public/avatars/`, `personas.ts`, tokens/`room.css`, route + `nav.ts` + preference `hw.ui` + both switches (default stays `classic`), e2e `storageState` choke point (below), sidebar, header, roster (desktop), skeleton/empty states.
- **R1b** agent drawer (read-only parts, handoffs of the agent, link to Conversation, live terminal), phone layout with bottom nav and stacked roster.
- **W1** the waiting-for signal (can run in parallel with R1a/R1b/R2; must be done before R3): shared model, parser, fold; `workedAt`; queue answer `waits` + parser; `findTeamOfPane`; `herdr-queue waiting-for|resume`; skill; personas/templates; wiki; wire e2e; backend and tests workers, independent review, secrev (new free text).
- **R2** hero (blocked vs lead-done rule), quick replies, the one inline composer, pager, toast, `lastmessage` Map store, push-tap room branch, phone conversation screen (keyboard behaviour tried on the owner's phone); **then the default flips to `room`**.
- **R3** usage strip and phone usage card (starts/stops the pollers); handoff strip from the queue log (exact) plus timeline links (`today`, own store) plus declared dependencies; expandable timeline; queue screen in Team Room style.
- **R4** animations, reduced motion, remaining keyboard review, screenshot comparison against the mock-up at 1440, 820 and 390 px, iterate; README, screenshots, memory.

## Tests

Unit: personas (every role, hash stability, no duplicate file), status mapping, hero question extraction (question mark, no paragraph, 160 clamp, hostile text), roster density, handoff rows, preference parsing (garbage key falls back to `room`), route parse. Also: hero rule (blocked shows terminal button only; worker done is no hero; lead done is), persona catalogue test, `resolveRoute` cases in `nav.test.ts`, `workedAt` drop function. Source tests in `css.test.ts` style (no `style=`, tokens present, reduced-motion block). E2E: about 20 tests call `h.browser.newContext({... storageState: await h.storageState()})` directly, so the one choke point is `h.storageState()` (`tests/e2e/harness.ts`): it returns `hw.ui=classic` in `origins[].localStorage`; a source test checks that every `newContext(` in `tests/e2e` passes `storageState` or is anonymous. Must be in place before the default flips. `needsyou.test.ts` stays on Classic and gets a room twin; new e2e for room (switch round trip and persistence, attention to reply on desktop and 390 px, drawer focus and Esc, push-tap marker, 44 px targets via real rects, no horizontal overflow at 390). W1: parser accepts/refuses every field (class, length, role regex, `by`), fold (last wins, cleared by sent/resume/done), answer parser round trip with a REAL frame, `herdr-queue` permission matrix (worker for itself, lead for any, other refused), client rule (stale when working, 6 h limit, awaited agent states), hostile text. Screenshots at three widths are produced and compared with the mock-up by the lead in R4 (a manual gate, not a pixel test).

## Known limits (stated up front)

Dependencies exist only when an agent declares them (W1), no task description beyond the queue task id, handoff content is not shown (who, when, and a task id only from the queue log or a declaration; intercom links are unlabelled), handoffs from intercom need the session's pi session files (same source and limits as the Work timeline), avatar art is AI generated and fixed per role, preference is per browser not per account.

No Error state (herdr has none; error turns are dropped on purpose). Observed handoffs follow the team prefix, which differs from the session name when a team was started with `--prefix`. An old open browser tab loses its Queue page after the W1 server update until it reloads. The usage and timeline numbers cost work on a phone only while the room is open (own `today` request).
