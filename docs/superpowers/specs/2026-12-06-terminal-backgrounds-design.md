# Terminal backgrounds: a picture or preset behind the terminals, per session (design, rev 2)

Status: **built** (2026-12-06, the whole branch `30d9a66..HEAD`, tag `[lc29]`; the e2e of the feature is `tests/e2e/background.test.ts`, 12/12 green). Rev 2 (reviews folded in: architect, secrev, planner builder check). Brainstormed with the owner on 2026-12-06 (idea `f7b034b7` in the Ideas list). The owner wants it for mood and decoration, as an individual styling option and to tell projects / herdr sessions apart at a glance; chose
option C (terminals over a dimmed picture, per session, with built-in presets AND an optional photo, uploaded re-encoded) and then delegated all remaining decisions to the lead; every lead's call is marked "(lead's call)".

Rev 2 changes vs rev 1: ONE dimming veil on the picture layer and all terminal layers transparent (stacked translucent layers would be ~100 % opaque); content-addressed files and two exact-path routes instead of name-keyed paths; the server STRIPS metadata with an allowlist walk instead of refusing Exif/APP13; the check order of the upload; teal's ANSI colours exempt from the contrast rule; four presets; smaller dimension cap; browser-support note.

## Intent and why
Every terminal in the web UI sits on solid palette colours. The owner wants a picture behind the terminal windows: decoration, personal styling, and a visual cue for which session they are looking at. In the grid the panes fill their cells with only a ~4 px gap
(fill mode), so a picture shown only AROUND the frames would be invisible: it has to show behind the terminal area, dimmed enough to keep the text readable.

## Goals
1. Per herdr session a background: **none**, one of **four built-in presets**, or **my picture**; a **default** used by sessions without their own; a **dimming** strength (subtle / medium / strong) per choice. Shared by all devices (server-side setting).
2. The picture shows behind the terminals of the SELECTED session (grid cells, the single/zoom view, the tail view); terminal layers are transparent over it. With no background set NOTHING changes (the CSS of today, byte for byte, opaque terminals).
3. Text stays readable: one dimming veil with a floor, and a test proves the default foreground keeps contrast >= 4.5 on the WORST-CASE background (pure white picture) for every palette and level (rule below).
4. A picture is picked on the phone/desktop, **shrunk and re-encoded in the browser** (max 1600 px long edge, JPEG, <= 400 KiB), and the server **strips every non-image segment again** before storing, so no location data survives even a non-browser upload.
5. Settings > Background: scope (this session / default), the choice, the dimming; a per-DEVICE switch "Show backgrounds on this device".

## Non-goals (v1)
No video/animation, no blur/frosted glass (`backdrop-filter`), no per-pane or per-tab pictures, no URL pictures, no colour extraction, no background in sidebar/status bar/dialogs/History overlay/placeholder panes, no per-device pictures (only the on/off switch is per device), no delete endpoint (files are content-addressed and garbage-collected), no change to herdr or the team scripts.

## Anti-goals (a failure even if it technically works)
- Unreadable default text over the picture; a behaviour change for owners who set no background; upload abuse (huge/odd/hostile upload, steered paths, wrong served type, location data reaching storage or other devices, unauthenticated read); a slow/janky terminal on a phone (no blur, no `background-attachment: fixed`, no layout shift when the picture loads); a changed fill measurement (cell stage, scrollbars, rows/cols).

## Approaches (the owner picked C)
A. Picture around the frames only: invisible in fill mode. B. Picture behind the terminals with dimming. **C (chosen):** B plus presets and an optional uploaded photo, server-stored and shared.

## The rules (lead's calls)

### Choice model and setting
`BgChoice` = `{ kind: "none" }` | `{ kind: "preset", id: 1|2|3|4, dim }` | `{ kind: "image", v: <16 lowercase hex>, dim }` with `dim` in `subtle | medium | strong` (default medium).
Setting `backgrounds: { default: BgChoice, sessions: { <session name>: BgChoice } }` (PUT_TABLE entry, default `{default:{kind:"none"},sessions:{}}`, audit `{ count }`). A session without an entry uses `default`.
Validation: `Object.keys(v.sessions).length <= 64` is checked BEFORE iterating; every key must pass `isSessionName` before it is assigned; the output `sessions` object has a NULL prototype; every lookup (server validator AND client `effectiveChoice(b, session)`) uses `Object.hasOwn`. (`constructor`, `toString`, `valueOf` are valid session names: the test table includes them.) A hostile `settings.json` resets only this key.
The client keeps the map small: when it saves, it drops entries whose session no longer exists (one filter). (64 x ~130 B = ~8 KB, far below the settings caps.) Whole-value put = last writer wins across devices, like quickReplies.

### Presets
Four presets built ONLY from palette tokens (`color-mix` of `--accent`, `--bg`, `--surface`, gradients/patterns), no colour literals outside palette blocks: Aurora, Dusk, Dots, Waves (the builder may tune names and shapes). They follow the palette. (Six were planned; four cut the visual-check matrix.)

### Where it is drawn (one veil, everything else transparent)
- All CSS lives behind the attribute `.main[data-bg]` (set by `MainArea` on `.main`, which knows the session) with `data-dim="subtle|medium|strong"`; WITHOUT `data-bg` no rule changes: the css.test.ts pins for `.cell-body` / `.term-frame` stay as they are.
- `.main[data-bg] { background: linear-gradient(var(--bg-veil), var(--bg-veil)), var(--bg-image, none) center / cover no-repeat, var(--bg); }` with `--bg-veil: color-mix(in srgb, var(--term-bg) <level>%, transparent)`; the three `[data-dim]` rules set the level (start 78 / 86 / 94 %).
- `.main[data-bg] :is(.pane, .cell-body, .term-frame, .term-wrap, .term-wrap .xterm, .term-wrap .xterm-viewport, .term-wrap .xterm-scrollable-element) { background: transparent !important; }` (`.xterm-scrollable-element` gets an INLINE background from xterm 6's theme, hence `!important`). Result: ONE composite (exact test math), the cell gaps get the same dim, the headers, `.pane-placeholder` and the History overlay (`.scroll-overlay`, own xterm outside `.term-wrap`) stay opaque.
- `termTheme` is NOT changed: `theme.background` stays opaque (xterm blends cursor, selection and inverse colours against it), so the block cursor, selection and cells with an explicit background are opaque patches as legible as today (TUIs with a painted background look patchy: expected).
- **Browser support:** `color-mix()` needs Safari 16.2+. With the single-shorthand design an unsupported `color-mix` drops the whole `.main[data-bg]` background declaration (fail-safe: the plain `.main` and its opaque children stay) BUT the transparent child rule would then show the plain `--bg` behind terminals: acceptable (readable).
- The picture is set by `style.setProperty("--bg-image", 'url("/api/bg?v=<hex>")')` with a ROOT-ABSOLUTE path (no `<img>`, no `blob:`; `img-src 'self'` already covers it). While loading the area shows `--bg` plus the veil: no flash, no layout shift.

### Contrast rule (new test `web/src/contrast.test.ts`, numbers read from app.css)
Composite per channel `c = round(a*term_bg + (1-a)*255)` (a = veil level; worst case = pure white picture). Rules for every palette and every level:
- `--term-fg` over the composite >= 4.5 (holds from about 65 %: the levels are conservative).
- Dim text (SGR 2 = fg at 50 %) >= 3.0.
- ANSI 1-7 and 9-15 >= 3.0 for **graphite and high contrast**. Indices 0 and 8 (black/bright black) are exempt in every palette (they fail 3.0 opaque already, by design).
- **Teal ANSI is exempt** (it ships xterm's legacy table; teal ansi-4/5/1 over a white picture are 1.4-2.7). Its worst values are pinned as a snapshot (like palette.test.ts' legacy exception) so drift shows. Settings > Background shows a one-line note: "Graphite and High contrast keep coloured text most readable over a picture." (lead's call, owner delegated.)
- Also pinned: levels strictly increasing and each 0 < a <= 100; `.main[data-bg]` is the only place a translucent veil is defined; no `backdrop-filter` and no `background-attachment: fixed` in app.css; a level that fails is raised, never the test relaxed.

### Picture pipeline (browser)
`createImageBitmap(file, { imageOrientation: "from-image" })` (on `TypeError` retry without the option), `bitmap.close()` right after drawing; draw to a canvas scaled so the long edge <= 1600 px (transparent areas painted on `--term-bg`); `toBlob("image/jpeg", q)`, q from 0.82 down in 2-3 steps to 0.5 until <= 400 KiB; refuse inputs > 25 MB or that do not decode (fixed texts; HEIC from a desktop browser that cannot decode it gets the same fixed error). Pure parts (`fitSize`, quality ladder) are unit-tested. Order: upload first (`PUT` -> `v`), then `settings.put backgrounds` with the new `v`.

### Server storage and API (content-addressed, two exact-path routes)
- Files `~/.local/share/herdr-webui/backgrounds/<v>.jpg` (`v` = first 16 hex of the sha256 of the STORED, stripped bytes), directory rules copied from the ideas store (`ensureIdeasDir`-style: dir 0700, lstat/uid/realpath checks, files 0600, `O_NOFOLLOW`, regular-file checks). No client-controlled name ever reaches a path: only a `v` that matches `/^[0-9a-f]{16}$/`. The same picture is shared across scopes for free.
- **`PUT /api/background`** (exact path, in the apiRoutes map): raw `image/jpeg` body, answers `200 {v}`. Order of checks: preflight -> Origin (every non-GET already) -> session cookie valid (401) -> `Content-Type: image/jpeg` (415) -> `Content-Length` present, `/^\d{1,6}$/`, <= 512 KiB (411 / 413, `Connection: close`) -> limiter take (429; one `createSettingsLimiter`-style instance, 6/min) -> read the body as a Buffer (the existing `readBody` returns a utf8 string and is changed to resolve a Buffer; login calls `.toString("utf8")`; the running size cap stays) -> validate/strip -> ONE synchronous section with no `await`: GC, count, temp file `wx` 0600, fsync, rename. Memory stays bounded by the limiter (<= 6 x 512 KiB per minute in flight).
- **Strip/validate (allowlist, no decoding):** a byte-level segment walk over the WHOLE input. Output = SOI + kept segments + EOI. Kept: DQT, DHT, DRI, exactly ONE SOF0/SOF1/SOF2 (8-bit precision, 1 or 3 components, each side 16..2048 px), SOS + entropy data (skip `FF00` and `RST0-7`, continue at the next marker so progressive scans with several SOS work). DROPPED: every APPn (Exif, XMP, ICC, MPF, JFIF thumbnail, Photoshop/IPTC), COM, and EVERYTHING after the first EOI (a second embedded JPEG, polyglot payloads). REFUSED (400 `bad_request`): missing SOI/EOI/SOF, a second SOF, SOF3/SOF5-15, DAC (arithmetic), DNL, truncated or overlong segment, more than 64 segments, fill-byte runs, size after stripping > 512 KiB. `v` = sha256 of the stripped bytes. (Rev 1 refused Exif; Safari's canvas JPEGs may carry a harmless APP1/APP13, which would have refused every iPhone upload.)
- **GC:** before writing, unlink files in the directory that the current setting `backgrounds` does not reference and that are older than 10 minutes (a fresh upload not yet referenced is younger); then if 66 or more files remain: `409 full`. Overwriting an existing `v` is allowed (a no-op rename).
- **`GET /api/bg?v=<16 hex>`** (exact path, login required, HEAD -> 405 like `/api/me`): serves the file with `Content-Type: image/jpeg`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, max-age=31536000, immutable` (passed in `writeHead`, overriding the global `no-store`; content-addressed so immutable is exactly right), no `Accept-Ranges`, Range ignored (200 full). Read with `O_NOFOLLOW` + `fstat` isFile + size <= 512 KiB; unknown/invalid `v` -> 404. (The cached bytes stay in the device's HTTP cache after logout: documented, decorative content.)
- Audit: `background_upload { size, v }`, `background_refused { code }` (through the code audit limiter, so a thief's probing shows up), plus the usual `settings_change { key: 'backgrounds', count }`; nothing the client sends beyond validated fields is logged.

### Client display and device switch
A small module `web/src/background.ts` computes the EFFECTIVE choice for the selected session (own entry else default, `Object.hasOwn`), re-validates the session name with `isSessionName` and `v` with `/^[0-9a-f]{16}$/` before building the URL (the route hash is craftable), sets `data-bg` / `data-dim` / `--bg-image` on `.main`, and drops everything when the per-device switch is off. The switch lives in `localStorage` key `hw.bgoff`, written only on a choice, following `textsize.ts` (`browserStore`) and OUTSIDE `settingsstore.ts` / `pendingsetting.ts` (their tests pin "no localStorage"). The picture is requested only while a session view with terminals is open.

### Settings UI (`Settings > Background`)
Scope selector [This session: <name>] [Default] (session scope hidden on the home screen); choice row (Use default / None / Preset / My picture); four preset swatches (same CSS); file button; the three dimming chips; the device switch; the contrast note; own status line. Every control reuses the pending-setting helper and the Settings conventions (text nodes, `min-height: var(--tap)`, no `style=`).

## Security notes (for the plan reviews)
- No client text reaches a path (only a validated hex `v`). The upload is parsed, stripped and re-hashed by the server, never decoded; served only to an authenticated user with a fixed type + nosniff + restrictive CSP. Orphans are collected; at most 66 files x 512 KiB = 33 MiB.
- A stolen web session could upload pictures and set backgrounds (cosmetic; audited; rate limited); it cannot read other files and a JPEG cannot execute (nosniff, CSP, `img-src`).

## Tests
- Shared: validator table (kinds, bad ids/dims/hex, the 64 cap checked first, prototype keys `__proto__`/`constructor`/`toString`/`valueOf`, null-prototype output, default shape, hostile file reset), `effectiveChoice`, `fitSize`/quality ladder, the contrast table (`contrast.test.ts`).
- Server: the strip/validate walker on crafted JPEGs (valid baseline, valid progressive with several SOS, APP1 Exif+GPS dropped, XMP dropped, a second JPEG after EOI dropped, trailing garbage dropped, JFXX thumbnail dropped, COM dropped, missing SOI/EOI/SOF, double SOF, SOF3, DAC, DNL, truncated segment, > 64 segments, side 15 and 2049, components 2/4, over-size), the endpoints (check order: no auth first -> 401 without burning the limiter; wrong type 415; no length 411; over 512 KiB 413; limiter 429; `v` of the response = sha256 of stored bytes; GET headers; invalid/unknown v 404; HEAD 405; GC of unreferenced old files; 409 full; modes 0600/0700, symlink and non-regular refusal; one synchronous write section; audit rows).
- Web: store/pending for the setting, the device switch, effective choice incl. `constructor`, the CSS pins (nothing changes without `data-bg`; only the specified selectors go transparent; no `backdrop-filter`/`fixed`; tokens only), pure pipeline parts, source checks (text nodes, no `style=`).
- e2e (throwaway sessions, harness-owned HOME): pick a PNG with `setInputFiles` -> stored JPEG has no APPn marker, <= 400 KiB, shows behind the grid on two pages; switch session -> its own/default picture; preset + dimming change computed styles; device switch off -> opaque terminals; fill measurements identical with and without a background (pty sizes, `clientWidth`/scroll, no scrollbars); unauthenticated GET refused.
- Manual (owner): iPhone photo (HEIC through the picker; Photos-library picks are usually transcoded to JPEG, Files picks may pass HEIC), real photos under each dimming level, scrolling smoothness on the phone, presets in all three palettes, History/scroll behaviour.

## First task: the SPIKE (gates the CSS tasks)
In the real app (DOM renderer, real `app.css`) with one preset and a static JPEG prove, with a short result file naming the exact CSS that worked: (1) the picture is visible through `.main > .pane > .cell-body > .term-frame > .term-wrap > .xterm`; (2) selection, cursor, inverse and explicit-background cells legible (opaque patches); (3) tail view clip / `data-cut` line; (4) fill measurements unchanged (`cellInfo` from `fill.test.ts`: stage, cols/rows, no scrollbars); (5) the History overlay stays opaque; (6) no `backdrop-filter`; (7) a `createImageBitmap`-based pipeline in the available browsers (a rotated photo, a 48 MP photo if a test image can be made); (8) dump the segment list of what `toBlob("image/jpeg")` produces in the available engines (WebKit if the Playwright install has it). A real iPhone check stays manual for the owner.

## What is left to the builder
Preset shapes and names, exact veil levels (tuned by the contrast test), the walker's details, the Settings layout, the quality ladder steps, the exact custom-property names (`--bg-image`, `--bg-veil`, `[data-dim]`).
