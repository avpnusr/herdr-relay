# Spike: terminal backgrounds (T0, [lc29])

Result: **the spec's veil design works in the real DOM renderer.** Items 1-6 (the T5 gate) all pass. Items 7-8 are informational.
Measured with `tests/e2e/spike-bg.test.ts` (throwaway, deleted in T8; harness throwaway session, own browser context with `serviceWorkers: "block"`, real `dist/web` app, Playwright chromium 159, xterm 6.0.0, default Teal palette). The CSS is injected with `addStyleTag`, the attributes set with `page.evaluate`; no product file was touched. The picture is a uniform WHITE JPEG (worst case), made by the page's `canvas.toBlob`, served by `page.route("**/bg-test.jpg")` as `url("/bg-test.jpg")` in `--bg-image`.

## The CSS that worked (T5 copies this)

```css
.main[data-bg] { --bg-veil: color-mix(in srgb, var(--term-bg) 86%, transparent); background: linear-gradient(var(--bg-veil), var(--bg-veil)), var(--bg-image, none) center / var(--bg-size, cover) var(--bg-repeat, no-repeat), var(--bg); }
.main[data-bg][data-dim="subtle"] { --bg-veil: color-mix(in srgb, var(--term-bg) 78%, transparent); }
.main[data-bg][data-dim="strong"] { --bg-veil: color-mix(in srgb, var(--term-bg) 94%, transparent); }
.main[data-bg] :is(.pane:not(.pane-placeholder), .cell-body:not(.cell-placeholder), .term-frame, .term-wrap, .term-wrap .xterm, .term-wrap .xterm-viewport, .term-wrap .xterm-scrollable-element) { background: transparent !important; }
```

- **The shorthand and the transparent child list are exactly the spec's / Amendments A1's text; no change was needed.** Attributes on `.main`: `data-bg="image"`, `data-dim`, inline `--bg-image: url("/bg-test.jpg")` (the real one will be `/api/bg?v=<hex>`).
- **`termTheme` is NOT changed** (`theme.background` stays opaque): the cursor, selection and inverse/explicit-background patches are legible as today (item 2).
- **`!important` on `.xterm-scrollable-element` is required**: xterm 6 writes an INLINE `background-color: rgb(10, 20, 24)` (the theme background) on every `.xterm-scrollable-element` (measured with `data-bg` off: `style="position: relative; background-color: rgb(10, 20, 24);"`). An inline style beats any normal author rule.
- With `data-bg` on, the ONLY elements under `.main` that still paint a background are the pane headers (`.cell-head*`), buttons, the xterm helper `textarea` / `.composition-view` (hidden helpers) and xterm's scrollbar `.slider` (`rgba(211,227,231,0.2)`, over the picture, fine). No terminal layer paints: one composite.
- No `color(srgb ...)` surprise: Chromium resolves `color-mix(... transparent)` to `color(srgb r g b / a)` in the computed style (`afterBg` of the tail-view line shows the same form), so T5's contrast test must parse the percentage from the **unresolved** `color-mix(...)` text in `app.css`, not from computed values (as A1 already says).

## Item 1: the picture is visible (PASS)

Pixel of an empty terminal cell (bottom-right inside `.term-wrap`) via screenshot, white picture `rgb(255,255,255)`, `--term-bg` `rgb(10,20,24)`; expected composite `round(a*term_bg + (1-a)*255)`:

| view | level | measured | expected | gap between cells (same dim) |
|---|---|---|---|---|
| grid 2x2 | before `data-bg` | 10,20,24 (= `--term-bg`) | - | - |
| grid | subtle 78 % | 64,72,75 | 64,72,75 | 64,72,75 |
| grid | medium 86 % | 44,53,56 | 44,53,56 | 45,53,57 |
| grid | strong 94 % | 25,34,38 | 25,34,38 | 25,34,38 |
| single (fill off) | subtle / medium / strong | 64,72,75 / 45,53,57 / 25,34,38 | same as grid (medium: 1 off from rounding) | identical |

All within the +-3 tolerance (worst deviation 1). The picture shows through `.main > .pane > .cell-body > .term-frame > .term-wrap > .xterm`.

## Item 2: selection, cursor, inverse, explicit background (PASS)

Medium level, composite `rgb(44,53,56)`:
- Explicit background (`\e[44m`): pixel `rgb(52,101,164)` = the span's computed `xterm-bg-4` colour, opaque.
- Inverse (`\e[7m`): pixel `rgb(255,255,255)` = the span's computed colour, opaque.
- Selection (double click, xterm DOM selection layer): the layer's computed background is `rgb(84,91,94)` and its pixel is the same (xterm 6 pre-blends `--term-sel` against the opaque theme background, so it is an opaque patch, not translucent). The empty cell next to it is `rgb(44,53,56)` = the composite, so the selection is clearly visible against the veil (+40 per channel, as legible as today).
- Block cursor (control mode, `xterm-cursor xterm-cursor-block`): pixel `rgb(255,255,255)` = its computed colour, opaque.
Expected side effect (as the spec says): a TUI that paints its own background shows opaque patches over the picture.

## Item 3: tail view (`data-cut`) (PASS)

Four panes at 100 rows, fill off, cell cut = 12 rows (`data-cut="12"`): `.term-wrap` keeps `overflow: clip` and its box (`y=75.25`, `h=252`); the rows start 108 px above the box (`rowsTop -32.75`) yet nothing shows above it (the pixel 3 px above the box is the pane header `rgb(15,58,67)`, not a row). The 2 px `::after` edge line is `color-mix(--muted 70%)` = `rgb(95,117,129)` against the veil composite `rgb(44,53,56)` right below it: clearly visible.

## Item 4: fill measurements unchanged (PASS)

One page, fill ON, 2x2 grid (4 panes): `stage` (`.cell-body` client size, header height), `frame` (`--fw`/`--fh`, rect), `font`, `data-cut`, scroll flags and `scrollWidth/Height` of `.desk` per cell, plus the REAL pty sizes (`/proc` via `ptySize`), measured without, with (`strong`) and again without `data-bg`: all three deepEqual; pty `91 x 15` on all four panes; no horizontal or vertical scrollbar in any cell.

## Item 5: History overlay stays opaque (PASS)

`.scroll-overlay` with `data-bg` on: pixel `rgb(10,20,24)` = `--term-bg`, computed background `rgb(10, 20, 24)`. It is not in the transparent list (its own xterm sits outside `.term-wrap`).

## Item 6: no `backdrop-filter` (PASS)

0 elements under `.main` have a computed `backdrop-filter` (or `-webkit-backdrop-filter`) other than `none`; the injected CSS contains neither `backdrop-filter` nor `background-attachment`.

## Items 7 and 8 (informational)

- 7: `createImageBitmap(blob, { imageOrientation: "from-image" })` works in the installed engine (chromium 159: 800x600 bitmap, `bitmap.close()` fine). **Only chromium is installed in this Playwright (`chromium-1255`); firefox and webkit were NOT available, so nothing was measured there** (real iPhone / Safari stays on the owner's manual list). Per A1 the hand-made EXIF-rotated file and the 48 MP canvas were cut.
- 8: segment list of Chromium's `canvas.toBlob("image/jpeg", 0.82)` (3000x2000 gradient, 45 466 bytes, 39 ms): `SOI, E0:16 (JFIF), E2:472 (ICC profile), DB:67, DB:67, C0:17 (baseline, 3 comp), C4:23, C4:20, C4:24, C4:21, DA:12`, then 44 705 bytes of entropy data incl. EOI. No Exif, no COM, no XMP. For T2: a real browser JPEG DOES carry APP0 and an APP2 ICC segment (472 bytes), which the stripper drops; the walker must accept this exact shape (also the uniform white 800x600 test JPEG of this spike, 3 608 bytes).

## What was not checked
Firefox, WebKit/Safari, a real phone (HEIC picker, scrolling smoothness), the other two palettes and presets (spike used Teal and a static JPEG; contrast over a real photo), `color-mix` fail-safe on a browser without it, the Settings UI (does not exist yet), anything about the server.
