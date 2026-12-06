# Adjustable text size (interface and terminal)

Status: design rev 2 (after an Opus design review), awaiting the owner's approval. Date: 2026-12-05. Size: a small change (client only).

## Intent
Text that is easier to read, set per device: a phone and a desktop want different sizes. The owner chose **option B**: the interface text AND the terminal text of the single and zoom views, stored **per device**.

## Goals
- A **Text size** section in the Settings panel with two radio groups (the delay chips' pattern, arrow keys, `var(--tap)` chips), applied at once:
  - **Interface text:** **Default / Large / Extra large** (100 %, 115 %, 130 %; no "Small": below 100 % the 44 px touch targets would shrink).
  - **Terminal text (single and zoom view):** **Auto / 12 / 14 / 16 / 18 px** (no 10 and no 20: 20 is above the 18 px normal maximum and would force fewer than 80 columns).
- **Per device, in the browser** (`localStorage`, keys `hw.uitext` and `hw.termtext`, the sidebar width's guarded pattern with an in-memory fallback when storage is blocked). Nothing goes to the server. Written only on a user choice, never at startup. No `storage`-event sync between tabs (the sidebar width has none either). The panel says: "This device only (the home-screen app on an iPhone keeps its own choice)."
- Applied before the app mounts, in `main.tsx` (`#app` is empty until `render()`, so there is no flash and no inline script; the CSP stays `script-src 'self'`).

## What the terminal setting changes, exactly
- **Auto** = exactly today: fill mode uses the fixed 14 px (`singlefont`), non-fill views auto-fit so the pane's whole width is visible (8..18; in **zoom** Auto may reach 22, bigger than any fixed step).
- **A fixed size** replaces both rules for the **single and zoom views only** (zoom is never fill-eligible: it only takes the non-fill path):
  - *Fill mode (desktop, fine pointer, single view at >= 900 px):* the font is the chosen size, and herdr resizes the REAL pane to the stage's columns/rows at that font (like resizing the browser window). **Floor: the real pane never gets fewer than 80 columns**: when the chosen font would give fewer, the largest font that keeps 80 is used instead.
  - *Non-fill (phone, touch, narrow window, zoom):* the font is the chosen size and is not fitted; a pane wider than the stage scrolls sideways (the existing `.term-scroll` / `.desk` overflow), and the view **sticks to the bottom** (the desk was at the bottom or just opened -> `scrollTop = scrollHeight` after every refit), so the agent's input line stays in view.
  - `?singlefont=` still wins when it is present in the URL (`parseFill` gains `singleFontSet`).
- **Grid cells are unchanged** (tail view fits its own font). The history overlay takes the live terminal's font (at open and at its own refit).
- **The interface scale also resizes panes in fill mode** (the cell header and the 26ch sidebar grow with it, so the stage shrinks): same effect as resizing the window, and the panel line says so: "On a desktop in fill mode a bigger text size makes herdr resize the panes, like resizing the window."

## Non-goals
Per-pane sizes, font family, line height, syncing between devices or tabs, browser zoom handling, grid cell fonts, a "Small" interface step, previews ("Aa") in the chips.

## Anti-goals (a failure even if it "works")
Clipped or overlapping UI at Extra large (sidebar, status bar, tab strip, dialogs, pills); touch targets under 44 px; a real pane below 80 columns; the agent's input line scrolled out of view on a phone; an invalid stored value breaking the page; the setting reaching the server; a refit loop.

## Approaches
- **A (chosen): attribute + CSS variable.** `<html data-ui-text="large">`; `:root { --ui-scale: 1 }`, `[data-ui-text="large"] { --ui-scale: 1.15 }`, `[data-ui-text="xlarge"] { --ui-scale: 1.3 }`; `html { font-size: calc(100% * var(--ui-scale)) }`; `--tap` and `--row-h` multiplied by the scale (the scale is never below 1, so touch targets stay >= 44 px). Same technique as `data-palette`; no inline styles. Media queries (719/700 px) and the JS fill width check (900 px) stay in device px (media-query `rem` uses the initial font size): by design. xterm text is in px and is unaffected by the root font size.
- B: `documentElement.style.fontSize` from JS: inline style from script, which the project avoids, and the pixel tokens would not follow.
- C: browser zoom: not under the app's control and absent on iOS home-screen apps.

## Design
- `web/src/textsize.ts` (its own module: `settingsstore.ts` must not touch `localStorage`, its test pins that): `UI_TEXT_IDS = ["default","large","xlarge"]`, `TERM_TEXT_IDS = ["auto","12","14","16","18"]`, `uiScale(id)`, `termFont(id): number | undefined` (`undefined` = auto), `parseStored(raw)` per key (anything else is the default), `uiText` / `termText` signals, `setUiText` / `setTermText` (validate, apply the `data-ui-text` attribute, persist inside try/catch, in-memory when blocked). No status line (these are local values; they must not use `settingsStatus`, whose "Saved" means "the server confirmed").
- `app.css`: the scale rules, `--tap`/`--row-h` as `calc(Npx * var(--ui-scale))` in the fine and the coarse rules, the cell-header container queries (460/380 px) converted to `rem` so they shift with the bigger header; fixed px boxes stay (status dot, palette preview, the 16 px iOS input floor).
- `PaneTerminal.tsx` / `term.ts`: the chosen size is **read at call time** (the signal's `get()` or a ref: `refit` is a closure built once per terminal) by `fillFont`/`nextFont` for `variant !== "cell"`; a change **subscribes like the palette** and calls `settle()` (the existing refit path: font differs, next-frame refit, new key compared with `fillSent`, debounced `term.resize`); `holdTitle`'s `titleKey` includes the interface scale (otherwise the reserved header height never shrinks again on a phone); "Fit pane to this screen" passes the chosen font as its target; the 80-column floor and the stick-to-bottom behaviour above.
- `SettingsPanel.tsx`: a section `text` (`data-section="text"`) with the two groups (testids `ui-text-<id>`, `term-text-<id>`), reusing the `.delay-group`/`.delay-chip` pattern, plus muted lines: this device only; fill mode resizes panes; wider panes scroll sideways on a phone.
- Docs: README line 385 ("Nothing is stored in the browser: no new localStorage key") becomes true only with the exception named: the sidebar width and the two text-size keys (line 139 stays true); the three e2e assertions that allow only `hw.sidebar` (`settings.test.ts:462`, `ui.test.ts:839`, `lifecycle.test.ts:410`) widen their filter to the two new keys and still assert that nothing is written at startup.

## My calls (owner may change)
Three interface steps and five terminal steps; the interface scale deliberately resizes fill panes (stated in the panel); the 80-column floor in fill; stick-to-bottom on fixed fonts; no cross-tab sync; no previews.

## Testing
Unit: `parseStored` per key (garbage, missing, blocked storage), the tables, the store applies the attribute and writes only on a choice, `fillFont`/`nextFont` with and without a fixed size and with `?singlefont` (`singleFontSet`), the 80-column floor, `titleKey`, the fit target, css tests (every id has a scale, `--tap` stays >= 44 px on touch, the container queries in `rem`, no inline styles or raw colours). e2e (throwaway session): Large survives a reload (attribute on `<html>`; another browser context stays Default); a fixed terminal size in the fill single view changes the real pane size (the harness's `ptySize`) and Auto restores it; an interface change in fill resizes the pane (the panel says so); a 390 px touch context scrolls sideways AND shows the bottom row; Extra large at 390 and 1100 px: no page overflow and every status-bar child's right edge inside the bar, sidebar and tab strip within their boxes. Not testable here: finger panning in the terminal scroll area on iOS, OS-level text scaling on top of `--ui-scale`, how it reads.

## Left to the builder
Chip layout and wording, the exact stick-to-bottom hook.
