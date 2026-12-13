# Deeper history: the screen fallback and the conversation view [lc44]

Status: **built** (reviewed; the review notes are folded in).

## Why
The owner opened History on an agent pane and saw "about what the live feed shows". Measured on herdr 0.9.5 against a pi worker pane with the exact request the server sends (`pane.read`, `recent_unwrapped`, `format: ansi`, 3000 lines): **70 lines, the visible screen only**, whatever `lines`/`source` say. The text format returns up to **1000 lines** (herdr's hard cap, `truncated: true`; about a quarter blank or repeated redraw rows in a pi pane). On a plain shell pane both formats return about 999 lines, so the cap is herdr's and the screen-only ansi reply is specific to the pi panes. The snapshot tells the two apart: pi panes report `scroll.max_offset_from_bottom: 0`, a shell pane after `seq 1 500` reports 500 (and its ansi read then returns real scrollback). The 2026-12-05 scroll-history design assumed 3000 coloured lines and nothing tested it against a pi pane: the tests only use the fake herdr.

The owner wants to **catch missed messages and questions in an agent's output**. Search in History (`3cafab78`) only makes sense after this.

## Goals
1. **Fallback (small).** When the pane has no scrollback for the ansi reply, History falls back to the text read (up to 1000 lines, no colours) instead of the 70 visible lines.
2. **Conversation view.** For a pi agent pane, History can show the agent's **conversation** from its own pi session file (`.jsonl`): user messages, incoming intercom messages, assistant text, tool calls (name and arguments) and tool results (shortened), as read-only text, as far back as the limits allow.
3. Read-only, never audited or logged (like History today), under cooldown and in-flight limits.

## Non-goals
Search and "load older" (later; the design keeps the door open); session branches (file order, all entries); thinking blocks; images; container sessions (v1: they keep the screen view); other agents than pi (claude/codex keep the screen view; their transcripts live in protected credential trees and need their own review).

## Anti-goal: path trust
The session path is reported by the pane's own process (`pane.report_agent_session`); `source` and `kind` are caller-supplied. A feature that reads that path unchecked is a file-read hole. **The path rules in section 3 are the only trust.**

## Approaches considered
- **A. Fallback only.** Small but capped at 1000 lines with blanks and redraws. Kept as step 1 and the fallback.
- **B. Read the pi session file (chosen).** Unbounded depth, no duplicates, exactly the questions and reports. pi-only.
- **C. Record the live stream.** herdr sends repaints, not scrolling text: unreliable. Rejected.
- **D. Ask herdr upstream** to lift the cap and return scrollback for ansi in pi panes. Not in our hands; a note for later.
- Alternatives for the source (intercom/report files, herdr data) were checked: they hold only what agents chose to send, or are capped.

## Design

### 1. The fallback
The hub snapshot (`w.raw.panes[]`) already carries `scroll.max_offset_from_bottom` and `agent_session`; no `pane.get` call is needed. New sync `hub.hasScrollback(name, pane, instance): boolean | undefined` (after the H1 gate; `undefined` = unknown = behave as today). In `ws-handler`: `ansi` and `hasScrollback === false` -> the text read (`source:"recent"`, `lines:2000`; herdr caps at 1000), sanitised with `stripHistory` + `capHistoryTail`, reply with `note: "text"`; otherwise as today. The text fallback does not count against the ansi concurrency limit. `Hub.history` keeps returning a string. Existing fixtures use `max_offset_from_bottom: 0` (`fakeherdr.mjs`, `hub.test.ts`): the default fake pane gets scrollback > 0 and a "no scrollback" case is added.

### 2. Protocol: a separate message
`pane.conversation` request `{session, pane, instance, version?}` and reply `{session, pane, text, truncated, version}` (like `pane.history`, no `instance` echo) or `{same: true, version}` when the client's `version` equals the current one (the client then keeps its buffer; this makes the ~3 s refresh cheap on the wire). Strict parse, own cooldown (2 s per session+pane), own error ref `conversation:<s>/<p>`. New error code `no_conversation` in `ERROR_CODES`/`ErrorCode`; client `errorText` gets the case. `pane.history` is unchanged except the optional reply field `note?: "text"`. Future parameters (a `before` cursor for "load older", a `query` for search) belong to this message only.

### 3. The reader (`src/server/conversation.ts`, two parts)
**Guarded tail reader** (generic, root per call) `createConversationReader({fs, now})` returns `read(path, root) -> {entries, truncated, version}`; one instance per server, created in `main.ts` and passed through the ws context (not a module global, not in `createHub` deps). It owns all trust checks and an **LRU cache of 8 rendered results**, keyed by realpath and validated by `(dev, ino, size, mtimeMs)`.
**Path rules (all must hold, any failure = `no_conversation`, the path never in an error):**
- the hub accessor `hub.agentSessionPath(name, pane, instance)` does: the H1 gate (`paneExistsImpl` with the instance); **refusal of container sessions BEFORE anything else** (`reachOf(name) !== undefined`, i.e. the watcher has `env`; an unknown backend also fails closed: the container's herdr is adversarial); the pane's snapshot entry must be an agent `pi` (a stale `agent_session` on a pane that no longer runs pi is refused); `agent_session` shape: `kind === "path"`, `value` a string <= 4096 chars without NUL, `source` is NOT checked as trust. It reads from the snapshot, no extra herdr call.
- the reader then: absolute, ends `.jsonl`; `realpath` inside `realpath(root)` by path-component compare (not `startsWith`); the `.jsonl` rule again on the realpath; `root` itself a real directory owned by the server's uid, not group/world-writable, under the home; the file opened fd-based with `O_NOFOLLOW|O_NONBLOCK` on the resolved path, then `fstat`: regular file, owned by the server's uid, not group/world-writable, `nlink === 1`, size >= 1; nothing but the opened fd is read. The realpath-then-open race on intermediate directories is accepted (owner-only tree, never mounted into a container).
- root = fixed `<homedir()>/.pi/agent/sessions` given by `main.ts` (Config has no top-level `piAgentFrom`; pi sessions kept elsewhere with `--session-dir` are `no_conversation`, a documented limit).
- async read of the **tail**: at most the last 8 MiB, cut to a line start; a single line larger than the window = `truncated` + empty, not an error.

**pi renderer** (pure, two stages: parse lines to entries, then entries to text; so search and anchors reuse the parse). File order, one JSON object per line, parse AND render inside one try/catch per line (a deeply nested argument must not throw out of the reader; every field type-checked, mismatches skipped). Kept:
- `message` with role `user` (content may be a plain string or blocks), `assistant` (text blocks in full, each block capped at 16 KiB; `thinking` omitted; images as `[image]`), `toolResult` (first 40 lines or 2 KiB, whichever first, then `[... N more lines]`);
- `toolCall` blocks: `-> <name> <arguments as one line, control characters removed, capped at 2 KiB>` (an outgoing report or question lives there);
- **`custom_message` entries with `display === true`** (pi-intercom stores every inbound intercom message that way): rendered like a user message with the fixed label `message`; content as string or text blocks, capped at 16 KiB; the label is never taken from `customType`.
Skipped: `system`, `bashExecution`, `custom`, `branchSummary`, `compactionSummary`, `compaction`, session/model entries.
Header per message: time from the ENTRY `timestamp` (ISO), re-formatted by the server as `YYYY-MM-DD HH:MM:SS` UTC (omitted if unparsable), role from the fixed set `you | assistant | tool | message`; headers are built from constants, never from file content; each header line self-resets its SGR.
Every file string goes through `stripHistory` (C0/C1/ESC removed; **the file is hostile text**). The assembled text goes through `sanitizeSgr` as defence in depth, then `capAnsiTail` (768 KiB, newest kept at a line start); `truncated` is set when the head was cut or the file tail was cut. `version` = hash of the cache key. The client renders the text exactly like the ansi history (no other escape path).

**Review notes (P2d).** The view shows the file the pane names inside the sessions root. It is not proven to be that pane's own session (a same-uid process can forge it), so the view is a convenience, not evidence. The root is fixed at `~/.pi/agent/sessions` in v1 (`piAgentFrom` is a container-credentials setting, not a host one); pi sessions kept elsewhere answer `no_conversation`.

### 4. Limits and wiring (`ws-handler`)
Conversation requests take a per-connection in-flight slot and a server-wide counter of 2 (like the ansi limit of 4), own cooldown key; never audited or logged. The overlay terminal's scrollback constant (`OVERLAY_SCROLLBACK`, 3200 rows) is raised for this view so the 768 KiB is not silently dropped to its last 3200 rows.

### 5. Client
History bar: a two-way switch **Screen | Conversation** (palette tokens only). Default for a pane: Conversation only when the pane's `agent === "pi"` and the session is not a container session; other panes never ask for it, and a `no_conversation` answer greys the entry ("not available for this pane"). The view reuses the read-only overlay terminal and its refresh rules (at the bottom every ~3 s using `version`, and the Refresh button). Notes: "no colours (no scrollback for colours here)" for the fallback, "older parts are cut" for `truncated`. The view choice is not stored in v1 (the default rule plus the switch is enough). `ScrollHistory.tsx` loses its "SPIKE (throwaway)" markers and `SPIKE_LABEL` in this change.

## Constraints
No new dependency, no new endpoint (rides `/ws` auth). The session file and its text never go to the audit log, a log line, a push or a Knot page. Tests never read the real `~/.pi`: reader tests use temp directories; the e2e uses the fake herdr and a temp sessions dir.

## Phasing
- **P0 backend:** protocol (`pane.conversation`, reply, `note`, `no_conversation`) + strict parser tests.
- **P1 backend:** the fallback (`hub.hasScrollback`, ws-handler pick, fake herdr scroll, fixture fixes). First a real-herdr check by the lead (done: see Why).
- **P2b backend:** pure renderer + hostile-text tests. **P2c backend:** guarded tail reader + cache + path/symlink/FIFO/owner/nlink/huge-file tests. (P1 || P2b || P2c, disjoint files.)
- **P2d backend:** `hub.agentSessionPath`, ws-handler wiring (cooldown, counters, `same`, errors), `main.ts` reader creation, e2e with the fake herdr.
- **P3a frontend:** scrollstate/store types and the `pane.conversation` hooks. **P3b frontend:** the switch, notes, `errorText`, scrollback constant, remove SPIKE markers, default rule.
- **P4 tests/docs:** update `docs/wiki/Terminals-fill-and-control.md` and `Sessions-and-the-pane-grid.md` ("last 3000 lines" is wrong), README line; no new wiki page.
Order: P0, then P1 || P2b || P2c, then P2d; P3 after P0; P4 last.

## Left to the builder
Exact function names and file layout, the number constants above (decided limits; change only with a reason), the CSS of the switch.

## Open calls for the owner
1. **Default view.** Conversation is the default for pi panes. Consequence: every secret an agent ever printed in a tool result (env dump, token, file contents) is one click away in any logged-in browser, also a remote one behind the proxy, and stays in that tab's terminal buffer; before, History showed about 70 screen lines. Tool results are capped at 40 lines / 2 KiB each. Recommendation (architect agrees): keep Conversation as the default. Alternatives: Screen as default, or tool-result bodies collapsed.
2. **Depth.** A very long session still loses its start (8 MiB tail read, 768 KiB shown) and a forked session lives partly in its parent's file; "load older" comes with search. Recommendation: ship v1 like this.
