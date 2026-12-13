# History search (A: search what the view shows) [lc45]

Status: built (the architect review is folded in).

## Intent
Find a word or an error in the History overlay (Screen or Conversation) and jump between matches, to catch missed questions and errors in an agent's output. Owner chose "A": search only what the view currently holds.

## Goals / non-goals / anti-goals
- Goals: a search bar in the History bar: input, previous, next, match count (`3 / 17`), close. Matches highlighted. Works on both views, desktop and touch.
- Non-goals: server-side search over the 8 MiB the server reads (that is idea B, later, built on `pane.conversation`); regex, case toggle, whole-word; searching the live terminal; remembering the query.
- Anti-goal: search must never make the overlay close unexpectedly, jump under the reader, or send pane text anywhere.

## Constraints
Client only (`web/src`), no server or protocol change. Pane text stays hostile: search only reads the terminal buffer that already holds the SGR-filtered text. The query is local, never sent, stored or logged.

## Approaches
1. **xterm search add-on** (`@xterm/addon-search`, same family as `@xterm/xterm` 6.0.0): wrapped lines, highlight of all matches, next/previous and a result count come built in. One small new dependency. **Chosen, needs the owner's explicit OK (new dependency, see Open calls).**
2. Own scan over the text string, then `select`/`scrollToLine`: no dependency, but wrapped rows (text lines vs terminal rows) and highlighting have to be hand-built. More code, more bugs.
3. Browser find (Ctrl+F): cannot see xterm's canvas text, and it would also find the page's own text. Rejected.

## Design
- **Add-on:** `@xterm/addon-search` 0.16.0 (exact pin; no peer dependencies; MIT; published by the xterm.js maintainer from the same monorepo as `@xterm/xterm`; 839 KB unpacked with source maps, small in the bundle; same release day as xterm 6.0.0). The lead installs it (workers do not touch the network or the lockfile). Loaded on the overlay terminal only.
- **Proposed API:** the add-on's highlights and result count use xterm's experimental decorations, which throw unless `allowProposedApi: true`. `createTerminal` pins it to false (`term.ts:151`), so the overlay's `make` sets it to `true` after `...o` (overlay only, one-line why; pane text cannot reach the API). Decoration colours must be `#RRGGBB`: take hex tokens (`--accent`, `--accent-bg`), and re-run the search in the existing `palette.subscribe` so a palette change recolours matches.
- **UI:** a **Search** icon button (aria-label) in the History bar and **Ctrl/Cmd+F** from anywhere inside the pane (not only the overlay: focus rests on the History button after opening) open a search row under the bar, input autofocused. **Enter** = next, **Shift+Enter** = previous, ▲ ▼ buttons, **Esc** closes the search row first (focus returns to the Search button), a second Esc closes the overlay. Case-insensitive, plain text, ~150 ms debounce. The count `3 / 17` (`1000+` over the add-on's highlight limit, `no match` at 0) has its own `role=status aria-live=polite`, separate from `.scroll-note`. Aria-labels on the input ("Search history") and the buttons ("Previous match", "Next match").
- **Keys (pure, unit-tested):** `onKey` computes `where = "search"` for events from inside the search row BEFORE the `.pane` test. `keyDecision` gets outcomes `"closeSearch"` (Esc in `search`), `"openSearch"` (Ctrl/Cmd+F with `where === "inside"`, with preventDefault; outside the pane the browser's find stays), and every other key in `search` is `"ignore"`.
- **Refresh interplay:** while the search row is open with a query, the 3 s auto-refresh is paused (`shouldRefresh` gets a `searching` input, tested). On every `reset()` (new answer, view switch, noConv fallback) call `clearDecorations()` and show the count as `...`. After a new answer: `scrollToBottom` then `findPrevious(query)` so the active match is the NEWEST one (never the oldest, never a jump to the top); the builder confirms where `findPrevious` starts. Closing the row clears highlights and resumes the refresh.
- **Touch:** the touchmove handler only scrolls when the touch started inside the terminal host, so dragging inside the search input does not scroll the view. After a resize (on-screen keyboard) with an active match, scroll that row back into view.
- **Limit (stated in the wiki):** it searches what the terminal holds: up to 15000 terminal ROWS (wrapped rows, so less text on a narrow screen), at most 768 KiB of text. The deep fix for older text is the later server-side search (B).

## Open calls (owner)
1. **The new dependency** `@xterm/addon-search` 0.16.0 (project rule: no new dependencies without the owner). Fallback if refused: an own scan over `buffer.active` (joining wrapped rows, case-insensitive `indexOf`, `select()` + `scrollToLine()`): next/previous and a count, but no highlight of all matches.

## Tests
Pure helpers (`keyDecision` with the `search` place and the `closeSearch`/`openSearch` outcomes, `shouldRefresh` with `searching`, `searchLabel(count, index)` including `1000+` and `no match`) get unit tests in `scrollhistory.test.ts`. The add-on itself is not unit-tested; a render harness does not exist, so the lead checks the overlay in a browser.

## Left to the builder
Exact CSS, label strings (English like the rest), where the dependency version is pinned.
