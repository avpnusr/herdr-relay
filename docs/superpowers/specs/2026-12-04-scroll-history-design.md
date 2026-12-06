# Scrollable output history in every terminal window

Status: **built, tried by the owner, merged** (2026-12-05). It was built as a spike on the branch `spike/scroll-history` (worktree `../herdr-webui-scroll`) and the owner tried it on the live service before it was merged. This document describes what was built; the "owner found" notes are the changes the try-out forced. The safety rules below still hold because the text comes from the pane (hostile).

## Why nothing scrolls today
herdr sends the screen as repaints (`full` frame, then deltas), not as text scrolling past (spike-m0 item 4: "there is no scrollback in the frames"). Lines that leave the top of the pane never enter the browser terminal's 5000-line buffer, so the live terminal has nothing to scroll back to. herdr itself keeps the scrollback: `pane.read` with `source: recent` (or `recent_unwrapped`, unwrapped) and `format: ansi` returns it with colours.

## Goal
In every terminal window (grid cell, single/zoom view, phone) the owner can open a **history view** of the pane and see what the agent printed earlier, a regular amount (**3000 lines**, not infinite), and get back to the live view. Read-only: no control lease, nothing typed, the herdr TUI view is not moved.

## UX (option A, chosen by the owner)
- **The history view opens ONLY through the pane header's History button**, which is a toggle (it shows as pressed while the view is open). There are **no gesture triggers**: the owner found scrolling in the live window irritating (the view opened while the owner meant to scroll the live output), so wheel, finger drag and Shift+PageUp do nothing in the live window. The live window is untouched by the feature.
- The history view is a read-only terminal laid over the live one (same size), loaded with the pane's last 3000 lines **with colours**, scrolled to the bottom (the newest lines), natively scrollable (wheel, touch, scrollbar, selection and copy work). Lines are un-wrapped at the source and re-wrap to the window width (good on a narrow phone).
- **While it is open** and scrolled to the bottom it refreshes every ~3 s (new output appears); while the owner has scrolled up it does NOT refresh (the view must not jump); a **Refresh** button reloads on demand. **The Refresh and Live buttons sit in a slim bar above the history text** (with the note about loading, truncation or an error on the left).
- The view is left by the **Live** pill, **Esc**, the **History** button again, or **typing a key** (a keystroke guard: in control mode a typed key would otherwise go to the live terminal unseen, so typing returns to the live view; Ctrl/Cmd combinations like copy do not). **Scrolling past the bottom never closes it**: there is no gesture exit, the owner stays in the view until one of those four ways out. The live terminal keeps receiving frames underneath.
- The old text modal (the plain popup with the last lines, no colours) is **no longer reachable from the button**: the button opens the scrollable view only.

## Server (backend)
- `pane.history` gets an optional boolean `ansi` (strict parse, `hasOnlyKeys` extended). `ansi: true` -> `hub.history(name, pane, instance, { ansi: true })` -> `pane.read { pane_id, source: "recent_unwrapped", format: "ansi", lines: 3000 }`. The value is `recent_unwrapped` **with an underscore** on the socket: only the CLI flag has the dash (`--source recent-unwrapped`). Without `ansi` everything is as before (text, 2000 lines, `stripHistory`).
- **SGR-only sanitizer** (`src/server/` + unit tests) for the ansi reply instead of `stripHistory`: keep only `ESC [ <digits ; :>* m` (SGR colours/attributes, parameters bounded in length and count) plus LF and TAB; drop EVERYTHING else: OSC (incl. 52 clipboard and 8 hyperlinks), DCS, APC, PM, SOS, other CSI sequences (cursor moves, erase, mode changes, scroll), bare ESC, C1 (U+0080-U+009F), NUL, BEL, BS, other C0, DEL; an unterminated or over-long sequence is dropped whole. Then the same tail cap, raised for ansi to **768 KiB** (colour codes are bytes), cutting at a line start, `truncated` as today.
- Limits unchanged: one read per (session, pane) per 2 s (`HISTORY_COOLDOWN_MS`), 2 in flight per connection, the text is never audited or logged. The refresh interval (3 s) stays above the cooldown.

## Client (frontend)
- A history overlay component rendered inside the pane (like `HistoryModal`/`ReplyDialog` placement rules: inside the pane, closes with it) built on `createTerminal` (the same hostile-output handlers as the live terminal: OSC 52 swallowed, links restricted, no input), `scrollback` 3200, read-only (`disableStdin`), fitted to the stage with the live terminal's font. The reply text is written with LF -> CRLF; the new `ansi` request goes through the existing history request path (its own slot is fine: one overlay at a time, closing it drops the text).
- Pure helpers with unit tests: the "at the bottom" rule, the refresh policy (refresh only when open AND at the bottom AND not loading), the touch scrolling (a finger drag is turned into lines), the phone font (a narrow box keeps at least 12 px), the keystroke guard (`Esc` closes, typing returns to the live view, Ctrl/Cmd does not), texts as text nodes, palette tokens only, no inline styles, `touch-action`/`overscroll-behavior` so the overlay captures the gesture and the page does not scroll.
- The live terminal has **no listener** for the history: no wheel, no touch and no key trigger opens or closes the view (the try-out removed them all).

## Tests and what cannot be tested here
Unit only: the SGR sanitizer table (keeps `ESC[31m`, `ESC[0m`, `ESC[1;38;5;208m`, `ESC[38;2;1;2;3m`, `ESC[38:2::1:2:3m`; drops `ESC]52;c;...BEL`, `ESC]8;;url ST`, `ESC[2J`, `ESC[H`, `ESC[?1049h`, `ESC P...ST`, a bare `ESC`, `\x9b31m`, NUL, BEL; keeps LF/TAB; over-long and unterminated sequences), protocol parse with and without `ansi`, hub args against the fake herdr (`source`, `format`, `lines`), the client helpers. **No e2e file** for the history view: it was built as a spike, so nothing visual is covered by the browser suite.

## What the owner found (the try-out)
The owner tried the spike on the live service. Two things changed because of it:

- **Scrolling in the live window was irritating**: the view opened while the owner only meant to scroll the live output. All the gesture triggers were removed; the **History** button is the only way in and the only way (besides Live, Esc and typing) out.
- **Scrolling past the bottom did not feel like "back to live"**: the gesture exit was removed too. The **Live** pill in the bar above the text is the way back.

The owner kept the feature, so it is merged.

## Non-goals
A live merged scrollback inside the xterm buffer (option B), scrolling herdr's own pane (option C), a history length setting, search in history, removing the History button, e2e.
