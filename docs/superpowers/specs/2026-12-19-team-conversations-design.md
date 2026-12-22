# Team conversations: assignments, agent-to-agent messages and a per-agent thread in the Team room

Status: built (v2, the architect review is folded in). Goal: the user uses the terminal only in edge cases; normal work, prompting and interaction with the team runs completely in the Team room.

## Goal

1. **Latest messages per agent.** Every roster card says what the lead last wrote to the agent and what the agent last wrote back, with who and when (today: "No assignment known" unless the worker queue knows the task).
2. **Agent-to-agent messages.** One feed of the intercom messages the team members send each other, with the full text.
3. **Per-agent thread.** Tap an agent: the conversation of that pi session (prompts, replies, short tool lines, received and sent messages) with the composer under it, live while it is open. Talking to the lead becomes a real thread, not "last message only".

Out of scope (later): approvals and interrupt from the room, queueing a brief from the room, agents that are not pi (their sent messages still show), partial token streaming, search, links in text, sending from the feed, the lead's own assignment (the owner's last prompt could be v2), "Load earlier".

## What exists (verified in code and in real session files, 2026-12-19)

- A pi session file holds, per agent: `message` entries (roles user, assistant, toolResult); a **received** intercom message as `custom_message` with `customType: "intercom_message"` (`details.from.name`, `details.message.id`, `details.message.content.text`, `brokerDeliveredAt`); a **sent** message as a `custom` entry `customType: "intercom_sent"` with `data.to`, `data.message.text`, `data.messageId`, outer `timestamp` (verified on 396 real entries; it covers send, ask and reply, so sent messages are read from this marker, never from the toolCall).
- Names are intercom names `<group>.<role>` (e.g. `herdr-relay.lead`); the tree's `agentName` is the role key (`lead`, `backend`; the lead may be unnamed). `laneOf` (`timelinefold.ts:137`) splits at the LAST dot; handoffs keep only `group === session` (`web/src/room/handoffs.ts:39`).
- `hub.agentSessionPath(session, pane, instance)` (`hub.ts:930-947`): refuses unknown pane/instance, container sessions, agents other than `pi`, session shapes other than `kind: "path"`, paths over 4096 or with NUL. The path is **the pane's own claim** (hostile).
- `conversation.ts` `withGuardedFile` (`:66-106`): raw path shape, root private and inside home, lexical then real containment, `O_NOFOLLOW|O_NONBLOCK`, `/proc/self/fd` re-check, regular file, same uid, no group/other **write** bits, `nlink === 1`. Its LRU holds 8 rendered texts. `readTail` drops a partial first line.
- ws `pane.conversation` (lc44) has `version`/`same`; `pane.lastmessage` (lc61) has not. Cooldown maps are **per connection** (`ws-handler.ts:206-210`); only the concurrency caps are server-wide. Errors without a `ref` reach the global lastError banner; `ref` mapping lives at `ws-handler.ts:975-995`.
- The timeline scanner (`timelinefold.ts:49-57`) reads the ids of both markers and the OUTER timestamp, no text, by design. **This spec adds the first free-text answer from session files beyond lc44/lc61**, so it follows their hardening.
- pi writes an assistant message when it ends, so a thread is live at message granularity. pi also writes every toolResult, so a busy worker's file grows by megabytes quickly: a fixed tail cannot hold 24 h (P1-2 below).

## Design

### F0 shared: one name rule (P1-1)

`paneOfName(tree, session, name)` in `src/shared/` (pure): split `name` at the LAST dot; the group must equal the herdr session name; the role maps to the pane with that `agentName`; role `lead` also matches `isLeadPane` (`push.ts:9-13`, so an unnamed lead works). No match: the entry shows the raw validated name (`TIMELINE_NAME_RE`) with no persona. The ONE function is used for feed labels, avatars, filter chips and the latest-message rule. Tests: both namespaces, the unnamed lead, another group, lookalikes (`Iead`) stay raw.

### Server

**S1. Entry extractor (pure).** `src/server/threadparse.ts`: lines in, entries out, no fs.

```ts
type ThreadEntry =
  | { k: "you" | "assistant"; at: number; text: string }
  | { k: "tool"; at: number; name: string; gist?: string }                 // one line, whitelist below
  | { k: "msg-in"; at: number; id: string; from: string; text: string }    // custom_message intercom_message
  | { k: "msg-out"; at: number; id: string; to: string; text: string };    // custom intercom_sent
```

Rules: `thinking` and toolResult never (toolResults are dropped in v1 for size; the tool line says what ran); only `display === true` custom messages of `intercom_message`; strings stripped like `conversation-render` (C0/C1 minus TAB/LF, bidi controls, lone surrogates); **per-entry cap 4000 UTF-16 units** (end kept for assistant, start kept for the rest, `truncated` flag); **content walked one level deep, at most 256 blocks per message, never recursive**; `from`/`to` through `TIMELINE_NAME_RE` (fails -> "unknown"); `id` through `TIMELINE_MSG_ID_RE`; `at` = the OUTER timestamp; a line over `LINE_MAX` is skipped; prefilter on `"intercom_` / `"type":"message"` before `JSON.parse`; never throws per line. **Tool gist whitelist:** `read`/`edit`/`write` show the path only (never the edited or written content); `bash` the first 120 chars of the command; every other tool its name only.

**S2. Thread answer.** ws `pane.thread {session, pane, instance, version?}` -> `{ entries, more, version }` or `{ same: true, version }`. Path via `agentSessionPath`; bytes via a new `tail(path, root, bytes)` on `ConversationReader` built on the same `withGuardedFile` (guards unchanged); tail **4 MiB**, `more: true` when the window cut the head; "newest 60 entries" means the newest that fit the byte cap (**192 KiB of JSON**, oldest dropped first). Own cache instance sized to at least the agent count (never the shared 8). Never audited or logged. Limits: per-connection cooldown 1 s (client interval 2 s stays above it), server-wide concurrency 4 with its own counter, plus a **server-side single-flight and a 1 s result cache per (session, pane)** so N open tabs cost one read. Refusals are all `no_conversation`.

**S3. Message index and feed (P1-2).** A per-herdr-session in-memory index `Map<id, FeedEntry>` (≤ 200 entries, 24 h, ≤ 256 KiB when sent), filled **incrementally**: a new reader method `readFrom(path, root, offset, max)` (same `withGuardedFile`; resets to a bounded first read on an `ino` change or a size shrink; the first read is at most the last 16 MiB; prefilter `"intercom_`), so a poll costs one `fstat` per file plus the appended bytes. Files come from `agentSessionPath` of the panes of THIS session only (no directory walk); **dedupe by real file (`dev:ino`); a file claimed by more than one pane is skipped** (the link is the pane's claim, not a fact). Merge by message id: the receiver side wins; `msg-out` entries whose recipient has no readable file still show. ws `team.messages {session, version?}` -> `{ entries, version }` or `{ same: true, version }`; the version hashes every per-file key AND the pane -> file -> agentName mapping, so a rename is not answered with `same`. Per-connection cooldown 2 s (client 5 s), server-wide concurrency 2, single-flight + 2 s cache per session.

**S4. Confirmed sender (P1-3).** A sender name in a received message is a claim: any same-uid writer, including the worker itself, can append `details.from.name = "<session>.lead"`, and the broker does not authenticate names. An entry is **confirmed** only when the claimed sender's own file holds an `intercom_sent` with the SAME message id. Unconfirmed entries show the raw name with "unconfirmed" and **never** feed the card rule. A message to a non-pi recipient has no receiver file: it is confirmed by its own `msg-out` (sender side), shown as "sent, not confirmed by the receiver".

**S5. Card rule (pure, shared with the client).** For an agent: the newest **confirmed** message from the session's lead (via `paneOfName`) within 12 h -> "Latest message from Milo · 12 min ago: <first line ≤ 120 chars>"; the newest message the agent sent to the lead -> "Last message to Milo · 3 min ago: <first line>". The labels say "message", not "instruction" or "assigned" (the lead's newest message is often "status?"), and never "done". A queue task id (`Task t12`) stays more exact and is shown beside it. The lead's own card has no source in v1; it keeps its current text. Status stays herdr's.

### Errors and polling (P1-4)

`pane.thread` and `team.messages` join the `ref` chain at `ws-handler.ts:975-995` (like `lastmessage`), the client stores **swallow `limit` and `no_conversation`** and wait for the next tick (no lastError banner). Intervals stay above the cooldowns. One start site per poller (pinned, the `startQueue` lesson); pollers stop while the page is hidden; their data is dropped on a session change and with the session.

### Client

**C1. Card and drawer.** The empty "No assignment known" box becomes the two lines of S5 (first line, one row each; the queue chip stays). Drawer, **Assignment** section: the full latest message from the lead (Show all) and the last message to the lead. Source: the feed answer.

**C2. Team messages view.** Room view `#/s/<s>/room/messages`. `ROOM_RE` (`route.ts:28`) becomes `(queue|messages)`; `shellstate.ts:26` gets a `roomMessages` flag; **every `view !== "queue"` condition in `RoomPage` becomes `view === undefined`** (else the hero, roster and strips render under the messages view); PhoneNav `current`, the sidebar active state, the page `h1` and the skip-link text follow; `viewreport` counts only `view === undefined` as watching the lead. `Shell.tsx` stays unchanged (RoomPage owns the view). Entries: the ONE sidebar nav gets **Messages** next to Worker queue (the T1a pattern; on a phone it sits in the Menu drawer), plus the handoff strip header ("Team messages · N"). Not in the room header (a third nav). Content: chronological list (newest at the bottom, scrolled there on open), each row `Ada → Kit · 14:03`, avatar of a **confirmed** sender, text collapsed to 5 lines with Show all, a filter row (All, one chip per agent). Rendering: text nodes only, `white-space: pre-wrap`, `overflow-wrap: anywhere`, every name and text in its own bidi isolate (`dir="auto"` + `unicode-bidi: isolate`) so RTL text cannot reorder the "Ada → Kit" label, collapsed height clipped (`overflow: hidden`, max-height) against floods of combining marks; no links, no markdown, no `style` attributes.

**C3. Thread in the drawer and PhoneChat.** A **Conversation** section above the composer: bubbles (you right, assistant left), `msg-in`/`msg-out` as labelled system rows, tool entries as a collapsed one-line group ("3 tool calls: …", opens on tap), polled every 2 s while open and visible, scrolled to the bottom unless the user scrolled up ("New messages" pill). The composer, quick replies, `promptAllowed` and the working-pi hint stay. Unsupported agent: "No conversation available for this agent" and "Open live terminal" stays.

### Honesty and limits (UI and wiki)

- Only pi agents on host sessions have a thread; other agents: "No message feed for this agent" (messages a pi agent sent to them still appear).
- Sender names are claims; the UI marks an unconfirmed one and never uses it for an assignment line.
- A message in flight and a half-written reply are not visible until pi writes them.
- A prompt typed in the terminal and one sent from the room look the same.
- After `/new` or compaction a thread starts from the new file; the feed index keeps its 24 h.

## Security

- All file text is hostile: stripped and capped (S1), JSON strings, **text nodes only**, bidi-isolated, no `innerHTML`, no markdown, no auto-links, no `style` attributes. Names and ids validated.
- Every byte read passes `withGuardedFile`; a failure is `no_conversation`, no reason, no path. Containers stay refused. No directory walk. A hostile huge file is bounded by the tail/first-read caps and the per-entry caps.
- Never audited, logged, in a push payload or in the service-worker cache; the client keeps one message set per session in memory only.
- Three new ws kinds validated in `parseClientMsg` (`session`/`pane`/`instance` shapes, `version` hex ≤ 64), token-gated like every ws message. No new env, file write or dependency.
- **The security review of S1-S4 runs on the PLAN, before F2**, not only at the gate.

## Increments (backend on the small model: ≤ ~300 lines each, failing test first, mutation check)

- **F0** `paneOfName` (shared) + tests.
- **F1** `threadparse.ts` incl. whitelist and block cap + hostile-line tests.
- **F2a** reader `tail` and `readFrom` + guard tests (swap, symlink, shrink, ino change, partial first line, one line over 1 MiB at the end).
- **F2b** protocol parse + tests.
- **F2c** `pane.thread` ws handler (ref, single-flight, cache, size cap, refusals).
- **F3a** pure merge, index, S4 confirmation rule.
- **F3b** incremental scan + `team.messages` ws.
- **F4** client: stores (pollers, swallow, visibility), S5 rule, `feedview`/`threadview`.
- **F5a** card lines + drawer Assignment. **F5b** Conversation in drawer and PhoneChat. **F5c** messages view, route, nav, `RoomPage` conditions. **F5d** CSS (Team look tokens).
- **F6** e2e on the `pifixture.ts` pattern: message shown once from both sides; card lines; thread prompt/reply/tool line; hostile file renders as plain text; **spoofed "from lead" shows as unconfirmed and gives no card line**; **a toolResult over 1 MiB after a message: the message is still shown**; one file claimed by two panes is skipped; container/non-pi says "No conversation"; a `limit` error never shows the banner; an appended line appears on the next poll.
- **F7** docs (`Team-room.md`, `Replying-to-agents.md`, `Known-limits`), screenshots.

Gate as for lc62/lc63: architect review of the plan, security review of the plan and of S1-S4, code review, `npm test`, `test-plan.sh`, container test, full `npm run e2e`.

## Decisions taken from the review (recommended, owner may override)

1. Depth: feed 24 h / 200 from the in-memory index, thread newest 60 (fit to 192 KiB); "Load earlier" later.
2. Tool lines: collapsed one-line groups with the whitelist.
3. Non-pi agents: "no feed" (their received messages show via the sender side).
4. "Messages" entry: sidebar nav next to Worker queue and the handoff strip header; not in the room header.
