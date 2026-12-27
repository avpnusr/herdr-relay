# Fill mode: panes fit their view, Take control keeps the size

Status: promoted (see Promotion tasks; e2e 60/60 with fill on by default). Built as a spike on 2026-11-29, tried by the user on the live service, approved for promotion into `main` ("Go ahead approved"). This is the design record of what is merged. Size: medium (client fit logic, one server change, e2e).

**Changed by lc120 (owner's decision of 2026-12-27):** the "desktop only" rule in point 1 and the retry timer in point 2 no longer hold. Every device and view fills, a size lease can never type, the device in use sets the size, and a waiting view asks again on `term.fit free` or on use. See `docs/wiki/Terminals-fill-and-control.md`.

## Why
The worker grid showed each terminal as a small framed window (the pane has herdr's size, the cell has the browser's shape), and the lead/single view looked different from tab to tab, because a pane keeps whatever size the last controller gave it. The user wants the terminals to fill their cell or stage, automatically, and the size to survive Take control and Release. (Earlier iterations: tail view in `2026-11-29-grid-fill-tail-view-design.md` stays as the fallback when fill is off or a pane is held by another browser.)

## What it does
1. **Fill mode** (default on, `?fill=off` disables it): a grid cell, and the single-pane view on a desktop (fine pointer and viewport width >= 900 px), holds the control lease underneath and resizes the REAL pane to exactly what its stage shows at a fixed font. cols = floor(stage.w / cell.w), rows = floor(stage.h / cell.h). The UI stays observe: no Controlling pill, no focus steal, no input. Fonts: grid cells 14 px (`?fillfont=8..18`), single view 14 px (`?singlefont=8..18`). A grid cell fills wherever the grid is shown (a wide touch device included); the single view needs a fine pointer and >= 900 px; a narrow layout (below 720 px) never fills.
2. **Lifecycle**: after a Release or any lost lease (socket back, stream reopen, another browser let go) the view re-takes the lease and re-fits by itself (~100 ms); a pane held by another browser stays observe with the existing note and retries on a backoff (2/4/8/16/30 s, polling because herdr gives no event). Take control inside a fill view is real control at the filled size without a resize. Leaving the view releases. Zoom stays manual. Fill is off on touch devices (coarse pointer) and on a narrow phone layout (below 720 px, one pane per screen); the single view also needs a viewport >= 900 px.
3. **Take control keeps the real size** (all variants): the server reads the pane's true terminal size (`herdr pane process-info` -> foreground pid -> `/proc/<pid>/fd` -> `/dev/pts/N` -> `stty -F <dev> size`, `src/server/ptysize.ts`) and starts the control stream at that size instead of the layout estimate (which reset the width to 119 on a headless session). Order: real size, last applied size, estimate. Audit field `size_source` = `pty` | `applied` | `estimate`.
4. **State badge in grid cells**: the status pill (idle, working, blocked, done, unknown) is shown in cell headers like in the single view (the cwd chip stays hidden in cells). The cell header stays on one line (title ellipsizes first); in very narrow cells container rules hide the pill (frame < 460 px) and then the size chip (< 380 px) so the buttons never clip; a controlling cell may wrap.

## Trade-offs the user accepted
- Fill resizes real panes. With **no herdr TUI attached** (the live `myproject` today) nothing else is affected and a pane keeps its size after the page is closed (herdr does not reset a headless pty). With a **TUI attached** to the same session the TUI draws a resized pane cropped (bigger than its box) or padded (smaller), never reflowed, for as long as a web view holds it; the size snaps back to the TUI's rect within milliseconds after release or if the browser dies (verified with tmux, `docs/spike-fill-tui.md`). Not verified: a real terminal emulator, real pi redraw cost, two TUI clients of different sizes.
- Workers' pi sessions redraw on every resize (window drag = one debounced resize per cell).
- 14 px cells are small: about 16 rows x 91 cols per cell in a 744x292 stage; a split cell can be 6 rows.
- Throwaway `webui-test-*` sessions stay visible in the session list (the user decided against filtering).

## Safety
`ptysize.ts`: pid strictly an integer, device path matched against `^/dev/pts/\d+$` and checked as a character device, `stty` via absolute path, args array, minimal env, 1.5 s timeout, one stty per control start, at most 4 pids, never throws, one lookup in flight per stream (dedupe), a release/close during the lookup cancels the pending control. A pane program gains nothing new (security review of 47f2ac7 + b8a1f50).

## Non-goals
No change to the tail view fallback, the zoom view, the lease rules, or the herdr layout (`herdr pane resize` is not used). No new localStorage key. No filtering of test sessions.

## Promotion tasks (this branch, `feat/fill-pty`)
1. Frontend/backend: remove spike labels and scratch wording from product code, keep behaviour and DOM identical; the three other `after()` temp-dir races (`ptysize.test.ts`, `herdr/cli.test.ts`, `herdr/stream.test.ts`) get the streams.test fix.
2. Tests: the e2e suite must be green with fill ON by default (tail-view tests that assume an observe-only cell use `?fill=off`), plus real e2e for fill (grid 1:1 sizing, Release/re-take cycle, busy-elsewhere note + no retry storm, single desktop gate and phone, `?fill=off`, window resize = one debounced resize); the spike scripts are deleted, the tmux TUI experiment becomes `docs/spike-fill-tui.md` (findings only).
3. Docs: README (fill mode, URL options, TUI caveat, `size_source`), `docs/e2e.md`, `deploy/README.md` (control start reads /proc and runs stty).
4. Review gate: correctness (`reviewer`), tests and maintainability (`backend`, a different model family), security (`secrev`); fix P0/P1, then merge to `main` (no push), restore the live service to `main`'s checkout, delete the worktree and the branch.
