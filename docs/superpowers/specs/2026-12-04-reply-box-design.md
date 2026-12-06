# Reply box: send a prompt to an agent from the browser

Status: design rev 2 (after the builder check and two Opus design reviews: design + security), awaiting the owner's approval. Date: 2026-12-04. Size: a project (new ws message, server action through the herdr socket, a socket-helper change, audit + limits, one composer dialog in the UI, security review).

## Intent and why
After a "Finished, waiting for you" push the owner opens the app and wants to answer the lead. Today the only way is **Take control** and typing into a terminal on a phone. A reply box closes that loop: tap **Reply**, dictate or type, **Send**, without taking over the terminal.

## Decisions by the owner (2026-12-04)
1. **Any agent pane** gets a reply box (lead and workers), not only the lead.
2. **Tap Send sends it.** The text stays in the box, visible and editable, until then; it is cleared only after herdr accepted the prompt.
3. **No Take control needed.** The prompt does not use the terminal's control lease: it works from the read-only view and while another browser or the herdr screen holds the pane. It is an explicit Send action, audited (without the text), rate-limited and length-capped.

## Goals
- A **Reply** button in the header of every agent pane (grid cell and single/zoom view) opens one **composer dialog**: a multi-line text field, **Send**, **Cancel**.
- The server sends the text with herdr's socket method **`agent.prompt`** (`{target: <pane id>, text}`), not the CLI: no process spawn, the text never appears in an argument list.
- The result is shown in the dialog: sent, or a clear reason (agent blocked, pane changed, too many prompts, herdr unavailable, **not confirmed**).
- Dictation works (a real `<textarea>`, not the terminal's hidden input).

## Non-goals
Attachments, a history of sent prompts, saved or quick replies (an idea for later), interrupting an agent, sending to several panes, sending to plain shell panes, waiting for the agent's answer (`wait`), a reply box inside the push notification, a panel docked under the pane header (rejected, see Client).

## Anti-goals (a failure even if it "works")
- The prompt text in any log, audit line, journal entry, error message, push payload, or ws message other than the request.
- The text typed into a place that is **not the agent's own input line**: a shell prompt (it would run as a command), a program in the agent's foreground (vim, less, a sudo/ssh password prompt), a permission dialog (Enter approves). This is the real route to unintended code execution; see the status gate and the spike.
- A prompt reaching a **different pane** than the one on screen (pane ids may be reused after delete and recreate).
- The same prompt delivered twice because a failure looked like "nothing was sent".
- A flood: many prompts per minute from one login.

## Security note (the owner accepted decision 3)
A prompt is a command to an agent, which can run code: as powerful as typing in a controlled terminal. A stolen session or a compromised page therefore gets the same power as Take control (not more: prompts are plain normalised text to agent panes, no raw keys, no Ctrl-C, no ESC; they are audited and rate-limited). What stays: login, `__Host-` cookie, exact Origin check on the ws upgrade, CSP, the explicit Send action, the limits, the audit line. Unlike a takeover, a prompt shows no controller badge (the text appears in the pane and in the audit line).

## Constraints
- Existing patterns: strict ws messages in `src/shared/protocol.ts`, `error` messages with a `ref`, the hub's `paneExists`/`instanceOf`, `createBudget` (notify.ts) for limits, `audit.ts` refuses fields named `prompt`/`text`/`input` (use a count), `isReplayable` in `web/src/ws.ts` (a `pane.prompt` is NEVER replayed after a reconnect, and `send()` never queues while offline: both already true, tests pin them).
- herdr socket: `agent.prompt` params `{target, text, wait?}`; an agent that is `blocked` is rejected with `agent_blocked` before any input is sent (herdr docs 0.9.5).
- iOS: textarea font-size >= 16 px; `interactive-widget=resizes-content` is not honoured by iOS Safari, so the dialog must work without it (a bottom sheet, as `ConfirmDialog` does for its input; to be checked on a real device).

## Approaches considered (my call, the owner handed the how)
- **A (chosen): `agent.prompt` over the herdr socket**, through `hub.prompt(...)`. No process, no argv, herdr's own `agent_blocked` check.
- B: the CLI `herdr agent prompt <pane> <text>`. The text would be in the argument list for the process lifetime, and `/proc/<pid>/cmdline` is world-readable on a default Linux (other local users), and a text starting with `-` is parsed as an option. **Only with the owner's explicit approval** (if the spike kills A, the task stops and asks).
- C: typing the text through the existing `term.input` stream. Rejected: needs the lease (decision 3) and would run in shell panes.

## The spike (plan task 1, gates the server task)
In a throwaway session (`webui-test-*`, `HERDR_*` unset, explicit `--session`), with `agent.prompt` called over the socket (and the CLI for comparison), establish and record in `docs/spike-reply-trace.md`:
1. Does `agent.prompt` accept a **pane id** as `target`, and does it return as soon as the input is accepted (no `wait`)? How long does it take?
2. Does it **refuse a plain shell pane**, and a pane whose **agent exited** (shell back at the prompt), and with which error codes? Does the snapshot keep a stale agent status after the agent exited (a reported state is sticky; `report-agent` from any process marks a shell pane as an agent)?
3. How is the text delivered: pty keystrokes, or via an integration? Bracketed paste (`ESC[200~ ... ESC[201~`)? Is the Enter separate?
4. What **LF** and **TAB** do in a plain shell, in real `pi` and in `cat` (submit early? autocomplete?).
5. What it does to a **`working`** agent: queued as the next input, or typed into the live turn?
6. Does herdr ever **reuse a pane id** within one server after delete and recreate? What does `terminal_id` do?
7. Works on a `cat` pane marked with `report-agent` (the e2e fixture), and herdr's real error codes for a missing/non-agent pane.
If the spike disproves A: stop, report, and let the owner decide (B or no feature). If item 2 shows no herdr-side guard for non-agent panes: the server takes a fresh `session.snapshot` immediately before the call and requires the agent entry plus a waiting status, and the remaining race is documented.

## Design
**Status gate (decision on top of owner decision 1).** Any agent pane qualifies, but a prompt is accepted only when the pane's latest status is **`idle` or `done`** (the agent is waiting at its own input line). `working` is refused (`not_waiting`-style `bad_request` text "the agent is working") **unless** the spike proves herdr queues the prompt instead of typing into the pty; `blocked` is refused (herdr's `agent_blocked`, also checked locally); `unknown` and plain shells are refused. The tree can be one read (up to 5 s) behind; herdr's own refusals are the last gate.

**Protocol (`src/shared/protocol.ts`, strict).** Client -> server `{t:"pane.prompt", session, pane, instance, gen, text}`: `session` via `isSessionName`, `pane` via `isPaneId`, `instance` as in `pane.history`, `gen` an opaque 8-hex pane generation (below), `text` a string of at most **16000 raw characters** (parser: shape and this ceiling only; else a malformed message). Server -> client `{t:"prompt.result", session, pane}` on success. Failures are `error` messages with `ref:"prompt:<session>/<pane>"` (both ids valid, else `ref:"prompt"`) so a refusal can never be credited to the wrong in-flight prompt. New closed codes in `ERROR_CODES`/`ErrorCode`/the client's `requestErrorText`: **`blocked`** and **`unconfirmed`** (only these two; herdr's own codes are mapped inside `hub.prompt`: `agent_blocked` -> `blocked`, not-found style -> `not_found`, anything else -> `failed`). Other refusals reuse `bad_request` (empty, too long, wrong status), `not_found` (pane gone / generation changed / not an agent), `limit`, `failed`. The text is never echoed. `pane.prompt` is a new case in the unparsable-message branch (`ref:"prompt"`).

**Pane generation `gen`.** The hub's instance does not change when a pane closes in one read and reappears with the same id in the next (only a pane present in both reads with a changed terminal id bumps it). So agent panes in the tree carry `gen` = the first 8 hex of a hash of the pane's `terminal_id` (opaque, not the id itself). `pane.prompt` carries it, the server compares it with the current raw snapshot (`hub.paneExists` extended, or a `hub.paneGen`), and a mismatch is `not_found`. If the spike shows herdr never reuses a pane id within a server, `gen` still stays (cheap, and the hub comment on counters is an assumption).

**Text rules (shared normaliser, used by the server AND the client's counter).** In `src/shared/`: normalise CRLF/CR/U+2028/U+2029 to LF; remove C0 controls except LF and TAB (this includes NUL and **ESC**, which makes `ESC[201~` paste breakouts and any CSI/OSC injection impossible), DEL, and the C1 range U+0080-U+009F (U+009B is a one-character CSI); refuse text that is not well-formed UTF-16 (`!isWellFormed()`, lone surrogates) with `bad_request`; then **TAB -> a space and each run of LF -> a single space unless the spike proves bracketed paste** (then LF is kept); reject empty or whitespace-only; cap **4000 characters** (the client enforces it with the same normaliser, the server answers `bad_request`). If line breaks are collapsed, the dialog says so ("line breaks become spaces"). Bidi overrides and zero-width characters are allowed (the text is the owner's own).

**Server gates, in this order.** logged-in connection; strict parse; normalise (empty / too long / ill-formed: no budget used); one prompt in flight per connection; per-login-session budget **6 per minute and 1 per 1.5 s**, keyed by the browser fingerprint of the login (not the connection, which a stolen cookie can multiply); `hub.paneExists(session, pane, instance)` (which already covers the instance and unverified state) plus the `gen` check; status `idle`/`done` (above); a global budget **30 per minute** (`createBudget`), taken last; the socket call. Per-connection counters reset on every reconnect, so the login-session and global budgets are the real bounds.

**`hub.prompt(session, pane, instance, gen, text)` and the socket helper.** `requestOnce` today rejects with "failed" for every failure, so "request written but no answer" cannot be told apart. Add an **opt-in** `{ack: true}` mode (used only by `hub.prompt`): it tracks `written` (set in the socket write callback); a timeout (10 s), close, error, bad line or buffer overflow **after** the write rejects `unconfirmed`; the same **before** the write stays `failed`; a herdr error reply keeps its code. `ping`, `snapshot`, `history` and the lifecycle helpers are unchanged (so `unconfirmed` never leaks into them). `hub.prompt` never puts params into an Error and nothing on its path logs. `prompt()` is added to the `Hub` interface: every fake hub in the tests implements it (the plan lists them).

**Audit.** `prompt_sent {session, pane, chars: <n>, result}` with the browser fingerprint, written in the promise handler even if the connection already closed; never the text. Limit refusals are not audited per message (like `settings.set`): at most one `prompt_limited` line per minute. The test scans every audit line, journal line and ws log of the prompt tests for the sent text.

**Client (`web/`).**
- **One composer dialog everywhere**, built on the existing `.backdrop`/`.dialog` pattern (a bottom sheet on a phone; centred from 700 px up), rendered inside the pane like `HistoryModal`, driven by **one composer slot in the store plus a per-pane draft map**. No panel under the header: it would shrink the stage, refit the terminal and, with `?fill`, resize the real herdr pane.
- **Reply** is enabled on every agent pane (including blocked: a disabled button shows no hint on touch). The reason (blocked, working, ...) is shown inside the dialog and **Send is disabled**. Cancel closes the dialog and **keeps the draft**.
- The textarea: `font-size: max(16px, ...)`, `autocomplete="off"`, no `<form>` element (no form history, no accidental submit), focused **synchronously in the Reply click handler / layout effect** (iOS opens the keyboard only inside the gesture). A live character counter uses the shared normaliser. Cmd/Ctrl+Enter sends on desktop; Enter is a newline.
- **While the composer is open, the terminal never takes focus**: the two `term.focus()` calls (control granted incl. the automatic fill re-grant, variant change) are skipped.
- States: idle, sending, sent (draft cleared, the dialog closes at once; it used to show "Sent" for 1.2 s), failed (text kept, reason, Send enabled), **unconfirmed** (text kept, warning "Not confirmed: it may have been delivered. Check the pane before you send it again.", the button reads **Send again**, never an automatic resend). The state is set **before** `send()` (a double tap inside the handler cannot send twice); one send in flight on the client. `send() === false` (offline) is `failed` at once. A socket drop while sending (`setConnection("down")`) and a client timeout of **15 s** turn `sending` into **`unconfirmed`**. A `prompt.result` arriving after that says "delivered" and clears the draft only if the text was not edited meanwhile.
- **Draft binding.** A draft belongs to (session, pane, instance, gen). It is unbound only when the instance or gen changes, the pane is gone, or its status becomes undefined (no longer an agent). Status flips between `idle`/`done`/`working`/`blocked` never discard it (they only enable/disable Send). Even when unbound the text stays visible with Send disabled and the note "The pane changed, not sent"; text is never deleted. The Send message always carries the instance and gen of the CURRENT tree at tap time.
- When the pane unmounts, is hidden or the route changes the dialog closes (like `closeHistoryFor`) but the draft and an in-flight state stay. Drafts are in memory only (no storage), cleared in `resetOnLogout` and on session expiry. Texts as text nodes; palette tokens only.

**Interplay with push.** A prompt makes the agent `working`; the notifier cancels a pending "Finished" alert when the lead goes `working` (covered by the existing tree-transition tests; there is no prompt-specific test). Not exact in two cases, accepted: a turn so short that it falls between two snapshot reads cancels nothing, and a prompt to a worker re-arms the lead's alert with the full delay once the team is quiet again.

## Testing
Unit: shared normaliser table (CRLF, U+2028/2029, C0, ESC, DEL, C1, NUL, lone surrogate, TAB/LF collapse, whitespace-only, 4000/4001); protocol strictness (ids, `gen`, extra keys, raw ceiling); `requestOnce` with `ack` against the fake socket (refused connect or a non-socket path -> `failed`; the server reads the request then closes -> `unconfirmed`; a herdr error keeps its code; the timeout with an injectable timer); `hub.prompt` against a fake herdr (status gate, gen mismatch, instance mismatch, `agent_blocked`, shell pane); ws handler (gates and their order, budgets keyed by login session, ONE in flight, `prompt:<s>/<p>` refs, audit lines, the text never in any line); every fake hub implements `prompt`. Client: composer state machine (socket drop and 15 s timeout -> unconfirmed, a late result, double tap, ref routing, draft binding/unbinding, Cancel keeps the draft), `isReplayable` rejects `pane.prompt`, the terminal does not take focus while open, resetOnLogout clears drafts. e2e (throwaway session, **without `?fill`** because fill takes the lease and would break the no-controller-badge check): a `cat` pane marked with `report-agent`, send from the page, the text appears in the pane, a blocked/working pane refuses, the page stays read-only, the audit line has no text.
**Not testable here:** iOS keyboard, dictation and the sheet on a real device; how real agents (pi, claude) handle prompts and multi-line text; a prompt arriving during a permission dialog; the short-turn notifier case; a herdr restart between the check and the connect.

## Left to the builder
The exact wiring of `gen` in the snapshot mapping, wording of texts, exact limit numbers (above are starting values), the dialog layout details, how the injectable timeout is done in the socket test.

## Risks and open limits
- The spike decides: `working` agents, line-break handling, whether herdr guards non-agent panes, the cost of `unconfirmed`. The plan's first task is the spike.
- The status gate is based on a tree that can be up to 5 s old; herdr's refusals and a fresh snapshot are the last gates; a residual race is documented, not eliminated.
- The text is the owner's own, but a real agent may still treat it as a command: that is the accepted purpose of the feature.
