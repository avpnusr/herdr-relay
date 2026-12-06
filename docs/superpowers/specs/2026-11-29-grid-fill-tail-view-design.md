# Grid cells fill their cell: bigger text, bottom of the pane (option D)

Status: Rev 2, approved by the user (reviewer pass done). Size: small change (web client only, fit rule and layout, no protocol or server change).

## Intent and why
In the 2x2 worker grid every terminal is a framed window, but it fills only about 83 % of its cell's width (measured on the real `myproject` claude-leads tab at 1715x660: cell stage 744x292, frame 620x281, font 10 px, pane 103 cols x 23 rows). Height is already full (96 %), so a bigger font does not fit whole. The user likes the look and wants the workers to fill the whole cell with only a small edge. Chosen in the browser mockups: **D** ("I follow your recommendation, let's go for D").

## Goals
- A grid cell's terminal spans the cell's width with the existing small edge, with real, crisp characters at a larger font, whenever the pane's own shape allows it (see Acceptance).
- The **bottom** of the pane stays in view (newest output, input line, status bar); the oldest rows at the top are cut and the cut is visible.
- Each cell still fits independently.

## Non-goals / anti-goals
- Single (lead) pane and zoom view stay exactly as they are (sizes, look, markup, the plain `N rows` chip). Phones/touch single-column unchanged.
- No pane resize, no pty change, no stretched letter spacing, no change of the title bar (mockup options E, B, C are out of scope; a slim title is a possible later step).
- At most a quarter of a pane's rows is cut in the grid (one exception: the floor case, rule 2).
- Nothing the pane prints can influence the cut indicator: it is app chrome, never an overlay drawn over the terminal.
- No new `localStorage` key (the rule "nothing but the sidebar width in localStorage" stays).

## Approaches considered (picked: D)
- **B stretch columns**: fills by spacing letters 18 % apart; airy, not like the CLI. Rejected.
- **C slim title tab**: only about +6 % font, covers part of the top row, hides the buttons. Possible later, mixes with D.
- **D bigger text, bottom-anchored**: picked. Bigger and crisp, newest output stays, layout-only change.
- **E resize the real pane**: needs the control lease and changes what the herdr TUI shows (unverified). Rejected for now.

## Design
1. **Fit rule (cells only, tail mode).** The existing `fitStep` is reused with the row count `rows' = ceil(0.75 x rows)` instead of `rows`: it then returns the largest font where the used columns fit the width and 75 % of the rows fit the height. That result is always >= today's whole fit, so no `max()` is needed, and the existing cap key (which already contains the rows), probe, hysteresis and no-flip guarantees apply unchanged. Visible rows `V = min(rows, floor(stage height / row height))`; the cut is `rows - V` rows at the top. If the font equals today's whole fit, nothing is cut and the cell looks like today. A pane limited by its width (e.g. 150 columns) simply stays at its width-limited font with no cut; a pane under 80 columns counts as 80.
2. **Floor case.** When even the 8 px floor does not show all rows (a very tall pane), today the cell clips the BOTTOM (`.desk` overflow with collapsed margin), hiding the newest output. In tail mode the cell always bottom-anchors and cuts the top, even above 25 %; the chip shows the real count.
3. **Presentation.** The frame is sized to the visible rows. The terminal element keeps all its real rows and is bottom-aligned inside a clipped viewport (CSS only: `overflow: clip` on the clip box, so a caret or IME reveal cannot scroll it; the xterm instance, stream, input and selection code are untouched). The cut is shown by **chrome only**: the size chip reads `V of N rows` and the clip box gets a subtle top edge (`::before`), the same convention as the existing frame hint. There is no text overlay inside the terminal (a pane could print the same words and the overlay would cover pane text).
4. **Toggle.** In a grid cell the size chip is a `button type=button` (single and zoom keep the span): visible text `V of N rows` is its accessible name, the action ("show the whole pane / show the bottom") goes in `title`, `aria-pressed` reflects "whole", Enter/Space native, pointer-down keeps the terminal focus like the other header buttons. The toggle triggers an immediate refit, and tail/whole is part of the held-title key.
5. **Where the choice is kept.** In memory only: a module map keyed by `paneKey(session, pane)`. It survives zoom, back and switching tabs; a page reload returns to the default (tail). No stale keys, no pane-id reuse problem. (Persisting it would need a spec amendment, one bounded `localStorage` key and an update of the e2e "no other key" test: not done unless the user asks.)
6. **Control mode.** A pane under control keeps the tail view. If the pane's cursor row lies in the cut rows (e.g. an editor), the cell shows a chrome marker in the chip (`cursor hidden above`) so typing is never silently invisible; there is no automatic switch (it would flap with editors). The user toggles to the whole pane.
7. **Known, accepted.** A drag-select upward can select the invisible cut rows before the scrollback moves, so Copy can include rows that were never visible. Documented in the README.
8. **Real numbers come from the real browser.** The mockups used fractional fonts; xterm rounds the character cell to whole pixels, so the first step measures the real myproject panes (read-only) and reports the font and cut the rule really gives (expected 11 or 12 px, 2 to 5 rows cut at 23 rows).

## Acceptance (measured in the DOM, not from app state)
For every grid cell in tail mode: **font + 1 would overflow the width or the 25 % bound** (that is, it fills as far as the pane's shape allows); frame height >= 90 % of the stage unless the pane is already whole; the last row (prompt) lies fully inside the clip; the clip offset is a whole number of rows; the cut count taken from the `.xterm-rows` children outside the clip equals the chip's number; the font rests after a toggle round trip (two samples agree); single and zoom unchanged (existing assertions green); no horizontal clipping; controls inside the cell. The myproject numbers (about 98 % width, font 11 or 12) are reported as information; some panes cannot reach 95 % (an 80-column pane is tail-limited near 76 %; an integer cell width at 1x pixel ratio caps some widths near 90 %).

## Tests
- Pure: fit rule with the real xterm cell model (103x23 in 744x292: font >= 11 and at most 25 % cut; a 60-column pane counts as 80 and gets the 25 % cut; a 150-column pane stays width-limited with no cut; the floor case bottom-anchors; an exact fit does not flip; independent cells differ; a `settleCell` tail variant proves no flip).
- Unit: the toggle (in-memory map, survives zoom and tab switch), the chip markup only in cells, the `cursor hidden above` marker rule, css pins (`overflow: clip`, no overlay element).
- e2e (extend the grid-fill test): the DOM checks of the Acceptance list, the toggle round trip, no new `localStorage` key, single and zoom unchanged.

## Left to the builder
The crop mechanism (margin or transform), the exact chip/marker wording, and the measurement script.

## Calls I made (change any of them)
- The cut is limited to 25 % of rows, with the floor-case exception (rules 1 and 2).
- The toggle lives on the size chip and is remembered **in memory only** (rule 5), because a `localStorage` key would break an existing rule and an e2e test.
- Control mode keeps the tail view and shows a marker when the cursor is in the cut (rule 6).
- The cut is shown by chrome only, not an overlay tag (rule 3); this replaces the "rows above" tag the mockup showed.
