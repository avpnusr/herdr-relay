# The Reply dialog shows the agent's last message (lc61) - design v2

Status: built (v2: the architect review is folded in; the one decision left open there is the single re-ask, section Client).

## Problem
The Reply dialog shows only the chips and the text field. To read the question the agent asked, the owner opens History first. On a phone that is two screens and a lot of scrolling.

## Goal
When the dialog opens for a **pi agent pane of a host session**, it shows what the agent said last: a small block above the chips with the END of the agent's last spoken message and its age. A "Show all" toggle opens the whole message (up to 4000 characters). Everything else about the dialog stays as it is.

## Owner decisions
1. **pi only, as approach A.** Claude panes, other agents, containers and plain shells show nothing new.
2. **Default view = a small portion, with "Show all".** The portion is the end of the message (the question is usually last): the last 5 lines, at most 400 characters. A message that already fits shows no toggle.

## Non-goals
- No Markdown, no HTML, no links: plain text only, as a text node (`dir="auto"`).
- No screen-text fallback for other agents. No polling: the text is read when the dialog opens, plus ONE re-ask when the pane's status moves into `idle` or `done` while the dialog is open. No history of earlier messages. No copy button.
- No audit event, no log line (the text is the agent's private output, like `pane.conversation`).

## Approach (A)
A new read-only websocket message, own small payload, same file guards as the Conversation view.

### Wire
- Client: `{ t: "pane.lastmessage", session, pane, instance }` (same shape and validation as `pane.conversation` without `version`).
- Server answer: `{ t: "pane.lastmessage", session, pane, text, at?, truncated }`: `text` at most 4000 characters (the END is kept; `truncated: true` when the start was cut), `at` the entry's own time in epoch ms (omitted when unparsable).
- Errors: `no_conversation` (no pi file, container, no spoken text in the current turn, any reader refusal; never a reason), `limit`, `failed`; `ref` is `lastmessage:<session>/<pane>`.

### Server
- `conversation-render.ts` gets `lastSpokenText(lines: string[]): { text: string; at?: number; truncated: boolean } | undefined`. It walks the lines (garbage lines skipped, never throws) and **resets at every `user` message, and LAZILY at a `custom_message`** (v2.1, review `lc61-r1`): in this team a worker's turn, and a lead turn woken by a worker, start with a `custom_message` (intercom), not a `user` line; but an idle session also stores a noWake note WITHOUT starting a turn, so a `custom_message` only marks a pending reset and the NEXT `assistant` message of any content (a `user` line at once) clears the candidate. While a woken turn has not yet written its first message, the previous text still shows; the re-ask on idle/done covers it. It keeps the latest `assistant` message that has non-empty TEXT. It does NOT use `contentLines` (that one caps a block at 16384 chars keeping the START, and emits `[image]`): a small loop over `type === "text"` blocks, `strip` plus the bidi controls (U+061C, U+200E-200F, U+202A-202E, U+2066-2069) removed, no per-block cap, then ONE surrogate-safe cut to the last 4000 UTF-16 units (sets `truncated`). `at` = `Date.parse(entry.timestamp)` as epoch ms (omitted when unparsable). Thinking, tool calls and images are not text. An assistant message whose `stopReason` is `error` or `aborted` and that has no text makes the answer `none` for that turn (no fall back to an earlier "Let me check X" of the same turn); an abort that kept partial text shows that partial text.
- `conversation.ts`: ONE internal helper `withGuardedFile(path, root, fn(fh, st, real))` holds steps 1-4, the `/proc/self/fd` check and every fstat rule (including `size < 1`) and calls `fn` inside the existing try/finally that closes the fd. `read` keeps the cache key, the LRU, `version`, `cached` and its 8 MiB tail in its callback; the tail loop takes the byte count. The new `lastMessage(path, root)` reads the last 1 MiB (partial first line dropped), no cache. **No rule is loosened and `read`'s behaviour is unchanged: `conversation.test.ts` passes UNCHANGED**; the refusal and FIFO tests are parameterised over both methods, not copied. A last line larger than the tail leaves nothing: the answer is `none`, never wrong text.
- `ws-handler.ts`: `case "pane.lastmessage"` next to `pane.conversation`: its own cooldown map (1 s per session+pane), the per-connection `historyInFlight`, and **its own server-wide counter (4, the `ansiReads` pattern)** so two History loads cannot starve it. The same `ctx.hub.agentSessionPath` gate (host sessions, pane runs pi). The malformed branch gives the ref `lastmessage`.
- `protocol.ts`: the client message, the server message and the parser (`instance` 1..128 chars, like `pane.history`).

### Client
- `web/src/lastmessage.ts`: signal `lastMessage` `{ key, status: "loading" | "ok" | "none", text, truncated, at }` keyed by `session/pane`. It asks ONLY when the tree's instance (`trees.get().get(session).instance`) is non-empty, the node's agent is `pi` and the session is not a container (the `defaultView` rule of `scrollhistory.ts`); otherwise it shows nothing and sends nothing (an empty instance would earn a bare `bad_request` banner).
- Routing in `store.ts`: its own `case "pane.lastmessage"`; the `error` router handles the ref `lastmessage:` BEFORE `lastError.set` (no banner for `no_conversation`/`limit`); a `down` hook turns `loading` into `none`; the logout `reset` clears the entry (the text is private). An answer for another key is dropped. An `ok` answer is accepted while `loading` or `none`, and `limit` never overwrites `ok` (a reopen inside the 1 s cooldown can see the refusal before the first answer).
- Where it asks: an effect in `ReplyDialog` keyed `[session, pane, instance]` with a sent-once flag per mount (three paths open the dialog and the push tap can open it before the tree arrives); the entry is cleared on unmount. **One re-ask** when the pane's status moves into `idle` or `done` while the dialog is open (opened mid-turn, the first text would go stale).
- `preview(text, truncated)`: `trimEnd`, split on `\n` (empty lines count), take the last 5 lines, drop leading lines while the result is over 400 characters, a single line over 400 keeps its last 400 UTF-16 units (surrogate-safe); a leading `...` (a real ellipsis character) when anything was cut or `truncated`; `fits` = nothing was cut (no toggle). The full view also starts with the ellipsis when `truncated`. Pure, unit tested.
- `ReplyDialog.tsx`: above the chips a `<section class="reply-last" data-testid="reply-last" aria-label="Last message of the agent">` with a label ("Last message, just now" / "N min ago": `ageText` returns "now", so a helper words it; time from `nowMs()` because `at` is the host's clock; no age when `at` is more than 60 s in the future), the text as a text node in a block with `white-space: pre-wrap`, `overflow-wrap: anywhere`, `dir="auto"`, and a button "Show all" / "Show less" (`data-testid="reply-last-toggle"`, `aria-expanded`, `aria-controls`). The expanded block has max-height about 30dvh with its own scroll and is focusable (`tabindex=0`, labelled); no `aria-live`. The toggle uses the same `keep` pointerdown rule as the chips (it must not take the keyboard away). While `loading` or `none` nothing is rendered. The dialog never waits for it. No `style` attribute (CSP); CSS in `app.css`; the test ids `reply-dialog`, `quick-reply-row`, `quick-reply`, `reply-text`, `reply-send`, `reply-cancel` stay.

## Safety
- The file path comes from a hostile pane process: the same guards as `pane.conversation`, shared code, not a copy.
- The text is hostile file text: stripped of controls by the renderer (TAB and LF survive), rendered only as a text node, never as HTML or Markdown.
- One more reader of the owner's own pi file; nothing is written, nothing is stored on the server, nothing is logged.
- secrev reviews the server part before the gate.

## Tests
- Pure: `lastSpokenText` with fixtures shaped like REAL lines: a `custom_message` turn start (resets), a `user` start, `role:"system"` with sections (skipped), tool-call-only and thinking-only messages (skipped), aborted/error with empty content (none) and with partial text (shown), an image-only message (none), a block over 16384 chars (the END kept), bidi controls, a pair split by the cap, garbage lines, `at`. `preview`: lines vs characters, empty lines, one 4000-char line, surrogate cut, `fits`.
- Reader: `lastMessage` refuses every case `read` refuses (symlink, other uid, group-writable, hardlink, outside root, non-`.jsonl`, directory, FIFO) with REAL temp files, parameterised with `read`'s tests; a file over 1 MiB answers from the tail; a last line over 1 MiB gives `none`.
- Protocol: the parser accepts the exact frame and refuses a bad `instance`.
- **Real frames (the lc58 lesson):** (1) an OUTBOUND test: the exact object `askLastMessage` passes to `send()` (via `setTransport`), JSON-encoded, goes through `parseClientMsg` and is accepted; (2) a ws test through `runConnection` with the REAL reader and a temp pi file: cooldown, own limit, `no_conversation` for a container, a non-pi pane and an unknown pane, the answer shape and the 4000 cap; (3) a store test fed a REAL wire frame; other-pane answer dropped, `error` sets `none` and shows no banner, `limit` never overwrites `ok`, `down` and logout.
- Dialog source test (block above the chips, toggle, no `style`, test ids kept).
- e2e: herdr's `pane report-agent --agent-session-path <file>` can plant the session path (checked in `--help`); the harness sessions root must be 0700 (umask 0002; `ws.test.ts:1050` does it). Plant a pi file, open the dialog, see the END of the message and the age, "Show all" shows the whole text, a pane without a file shows no block, Send still works, no console error, no CSP violation. If planting fails, the e2e covers only "no block, Send works" and the server is proved by the real-reader ws test. Mutation checks on the `preview` limits, the reset rules and the tail size.

## Increments
One feature, two stages. S1 server (then secrev): (a) the reader refactor alone, existing tests unchanged; (b) `lastSpokenText`; (c) `lastMessage` with the parameterised refusals; (d) protocol, ws case, own counter, real-reader ws test. S2 client: the e2e plant spike first, then `lastmessage.ts` with routing and the round-trip test, then dialog and CSS, e2e, docs. S2 becomes its own increment only if the spike fails.

## Docs
`docs/wiki/Replying-to-agents.md` (what the block shows, pi only, the preview rule), `docs/wiki/Security-model.md` (one more reader, same guards), `docs/wiki/Known-limits-and-untested-cases.md` (pi host panes only; the message is read once when the dialog opens; a turn that ended in tool calls only shows nothing; text longer than 4000 characters shows its end).

## Known limits (accepted)
- Read when the dialog opens, plus one re-ask when the pane becomes idle or done; nothing else refreshes it.
- A turn that ended in tool calls only, or in an error or abort without text, shows nothing (`none`). An abort that kept partial text shows that partial text.
- A hand-edited or non-pi-format session file shows nothing. A pi `/tree` move that adds no entry leaves the end of the file on the abandoned branch (not verified).
- A last session line larger than 1 MiB shows nothing.
