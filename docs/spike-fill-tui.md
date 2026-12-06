# Fill mode vs the herdr TUI (experiment, herdr 0.9.5)

Question: fill mode resizes the REAL pty of a pane to what a web cell/stage can show (`terminal session control --cols --rows`). What does a person see in a herdr TUI attached to the same session while the web holds the panes at those sizes? Measured once with a throwaway session, a tmux-hosted TUI client and a controller per pane (the same stdin JSON the app sends: `terminal.resize`, `terminal.release`). The scratch scripts are gone; the method is below.

## Method
- Throwaway session, `herdr --session <throwaway>` attached inside tmux 3.5a at **160x50** (`tmux capture-pane -p` shows what a person sees). Tab area 134x49, 2x2 layout: rects 67x25 / 67x24, which herdr turns into ptys of **rect - 2 cols x rect - 2 rows** (65x23 for A and B, 65x22 for C and D). A second, hidden tab held one more pane.
- Panes ran a test program that draws a border around its WHOLE pty, prints its size on every SIGWINCH and shows typed keys (A, B, C), and one pi-like reflowing text program with a boxed prompt at the bottom (D).
- Controllers: `herdr terminal session control <pane> --cols N --rows M --takeover`, one per pane; sizes compared with herdr's `viewport_rows`; time measured by polling the program's own size every 50 ms.

## Sizes (rows x cols as the program printed them)
| step | A | B | C | D |
|---|---|---|---|---|
| baseline, TUI 160x50 | 23x65 | 23x65 | 22x65 | 22x65 |
| A controlled 122x18 / then 90x30 | 18x122 / 30x90 | = | = | = |
| all four controlled | **20x80** | **15x100** | **26x60** | **12x140** |
| keys typed in the TUI (focus A) | program received them | | | |
| all four released | 23x65 | 23x65 | 22x65 | 22x65 |
| `herdr pane resize` (TUI layout) while nothing is controlled | follows the rect (pty = rect - 2) | | | |
| `herdr pane resize` while A is controlled 80x20 | **20x80 kept**, only its box changes | follows | follows | follows |
| TUI window 160x50 -> 140x45 while A,B are controlled | **20x80 kept** | **15x100 kept** | 18x55 follows | 20x55 follows |
| control child SIGKILLed | 20x80 -> its rect size | | | hidden-tab pane 15x70 -> 49x134 |

Layout rects never changed in any controller step.

## Findings
- **What the TUI draws.** The pane box stays at the rect (herdr's own border never moves, tears or garbles). The pty is shown **top-left aligned, cropped, not scaled and not reflowed**: wider than the box, the right part (and the right border) is invisible; taller than the box, the **bottom rows are invisible** (for pi: prompt and status line); narrower or shorter than the box, blank margins right and bottom inside the box. Example, A controlled 122x18 in a 65x23 box (right side cut, 5 blank rows below the program's bottom border):
```
│┌─────────────────────────────────────────────────────────────────┐
││+----------------------------------------------------------------│
││| keys:                                                          │
  ...
││|                                              A rows=18 cols=122│
  ...
││|                                                                │
││|                                                                │
││+----------------------------------------------------------------│
  ... (blank rows down to the box bottom)
││                                                                 │
```
- A program laid out for the web size reflows for that size (D at 140 columns): the TUI shows the first 65 columns of each wrapped line, cut mid-word.
- **Four panes at once** (80x20, 100x15, 60x26, 140x12): three lost their right side, three had blank rows at the bottom, one lost its bottom 4 rows. The sidebar, tab bar and boxes stayed well-formed, other panes were never touched.
- **No flicker** seen: 5 captures over 2 s after every change were identical (tmux only shows settled screens).
- **Keyboard** typed in the TUI into the focused pane reached the program while all four were controlled; the display stayed coherent. A TUI layout resize does not change a controlled pty; a TUI window resize does not either (the web wins), uncontrolled panes follow the TUI.
- **Timing.** Resize applies 2-60 ms after the `terminal.resize` line (first `control` spawn 55-264 ms). `terminal.release` of all four: every pty back at its rect size in **2-12 ms**, the programs redraw correctly, also for a pane in a hidden tab (15x70 -> 49x134, the whole tab area). SIGKILL of the control child: restored within one 50 ms poll, nothing stuck, nothing to clean up.

## Verdict for a person watching the same session in the TUI while the web holds the panes
**Ugly, not broken.** No crash, flicker, layout change or lost keyboard input; everything snaps back within ~12 ms of release or of the browser dying. While the web holds the panes, every held pane is shown cropped (bigger than its box: right side and bottom rows invisible) or padded (smaller), the TUI user cannot undo it from the TUI, and programs such as pi redraw for the web size. It lasts exactly as long as the controllers live. Mitigation in the app: `?fill=off` (and the per-cell tail view) keeps panes at their size.

## Not verified
- A real terminal emulator (tmux shows settled screens only: no cursor position, no sub-frame flash); the TUI cursor of a pane whose cursor is outside its box; mouse/scroll in the TUI over a resized pane; wide characters at the crop edge.
- A real pi (alt screen, bracketed paste, kitty protocol, redraw cost on every SIGWINCH), scrollback/`pane read` while resized.
- Typing into a non-focused pane; two controllers racing (`--takeover`) while a TUI is attached; many resizes per second (a few were sent); a second TUI client of another size.
