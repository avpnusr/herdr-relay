# End-to-end tests (`npm run e2e`)

`tests/e2e/app.test.ts` drives the real app (`src/server/main.ts serve`) with a real chromium (playwright-core) against a **throwaway herdr session**.

## Prerequisites

- `npm run build` (the app serves `dist/web`), herdr 0.9.5 at `~/.local/bin/herdr` (or on `PATH`).
- Chromium as for pi-command-center: the playwright browser cache plus the user-space libs in `~/.local/lib/pi-cc-deps` and `~/.local/share/pi-cc-fonts/fonts.conf` (the harness adds them to `LD_LIBRARY_PATH` / `FONTCONFIG_FILE` when they exist).
- Run it from any shell, also from inside a herdr pane: the harness strips every `HERDR_*` variable (a pane exports `HERDR_SESSION`, `HERDR_SOCKET_PATH`, ... and would redirect the CLI to the outer session).

## What the harness does (`tests/e2e/harness.ts`)

1. Starts `herdr --session webui-test-e2e<rand> server` detached (headless; see `docs/spike-m0.md`), waits until `herdr session list --json` says `running`, creates workspace `e2e` with one shell pane in a temp dir and waits for the prompt.
2. Creates a temp config dir with `config.json` (`port` = a free port, `cookieSecure: false`, `herdrBin` absolute), runs `node src/server/main.ts init` with `HERDR_WEBUI_CONFIG` to get the token (stdout), then starts `main.ts serve` in its own process group and waits for `/api/me`.
3. Logs in once through the API and reuses the cookie (`storageState`) for every browser context, because the server limits logins; the UI login has its own test. `invalidateState()` after a test that ends all logins.
4. `stop()` (in `after`, in `finally` of a failed start, and on exit/SIGINT/SIGTERM): kills the app, `herdr session stop` + `delete` for **every** throwaway session it created, kills their server groups, removes the temp dir.

Safety: `guardSession()` runs before every herdr call and refuses anything not named `webui-test-<alnum>` (so never `default` or `myproject`). Each test process has its own herdr config dir (`configRoot`, under `/tmp`), so the app and every `herdr` call see only that run's sessions, never the user's or another test file's; files can run in parallel (`--test-concurrency`). Process checks (`pgrep`) are scoped to `--session <throwaway> terminal session`, so other apps' bridges do not matter.

The **fill mode** (default ON) resizes the REAL pane of every grid cell and of the single and zoom views on every device (desktop, phone, tablet, narrow window) to what the stage shows, and the device in use sets the size. The tests that
assert the old, observe-only behaviour (tail view, size chip, clipping, "the font follows the stage", busy/takeover) open with the mode off:
`noFill(url)` puts `?fill=off` before the hash, `openPane(h, page, { fill: "off" })` opens a pane that way. The tests of the new behaviour do not.
The pane's pty size is measured with `ptySize(t, pane)` from the harness: `herdr pane process-info` -> the foreground pid -> `/proc/<pid>/fd` ->
`stty -F /dev/pts/N size`, never from the app.

## Tests

| Test | Checks |
|---|---|
| login, see the throwaway session, open its tree | UI login, sidebar `session-row` (`data-state=running`), click, its `tab` and the single `cell` of the pane |
| open a shell pane read-only and see its prompt | xterm under the app's CSP, pane `data-mode=observe`, the pane header offers a Take control button (a read-only pane), no console/page/CSP errors |
| typing in observe mode sends nothing | pane text unchanged after typing (spec H3) |
| take control, type `echo e2e-$((6*7))`, see `e2e-42` | control path end to end, release |
| a second browser gets busy and can take over | `busy` notice, `Take over`, `data-mode` flips (first browser demoted) and its input dropped (opens with `?fill=off`: the fill lease would hold the pane without a notice) |
| stop session requires the typed name and shows stopped | row menu `Menu of <name>` > `session-stop`; dialog disabled until the exact name; second throwaway session; row `data-state=stopped`; real sessions untouched |
| logout-all closes the terminal and no child herdr process remains | sidebar `log out all browsers`; login form in both browsers, old cookie 401, no `terminal session` child left |
| a pane printing 50 MB with a stalled client does not freeze the pane | raw WebSocket client stops reading; pane finishes, a healthy client keeps getting frames, app RSS bounded, stalled connection stays open (Review Focus 2) |
| an idle session does not flood the browser with identical tree messages | regression for a hub loop found by the first green run (about 17 identical trees/s) |
| observe shows a 150-character line uncropped on a wide pty (I3) | own throwaway session; pty widened to 200 cols via a controller, 150-char line printed, the observe frame must contain all of it. **Red until the backend observes at a generous width** (observe at the layout estimate, 119, crops it) |
| behind a TLS reverse proxy on another host name | `harness.startProxied()`: second app instance (`host` = LAN address or 0.0.0.0, `allowExternalBind`, `allowedOrigins: [https://webui.test:<port>]`, `cookieSecure: true`) behind a Node https proxy (self-signed cert from `openssl`, headers incl. Host/Origin/Cookie forwarded unchanged, WebSocket upgrades piped). Chromium maps `webui.test` to 127.0.0.1 with `--host-resolver-rules` (no /etc/hosts). Asserts: login sets the Secure HttpOnly `__Host-hw_session` cookie, session list and tree arrive, read-only terminal shows a marker; direct to the app port: wrong Host 421, foreign Origin 403, missing Origin 403, proxy origin reaches the token check (401) |

Each test cleans up its browser contexts in `afterEach`; `npm run e2e` runs with `--test-concurrency=1 --test-timeout=240000`. Wrap manual runs in `timeout 2400` so a hang cannot block a shell.

Note: the proxied test binds the second app instance to a non-loopback address (that is the point of the test), so for the ~15 s the test runs it listens on the LAN, protected by a fresh random token and the Host/Origin checks. The proxy, its app process, the extra chromium and the temp cert are killed in `stop()` and on exit/signals.

## Troubleshooting

- `dist/web is missing`: run `npm run build`.
- Leftovers after a hard kill (check no other run is live): test sessions live in `/tmp/hw-cfg-*`, so a plain `herdr session list` never shows them. Look with `pgrep -af 'session webui-test-'` and `for d in /tmp/hw-cfg-*; do XDG_CONFIG_HOME=$d herdr session list --json; done`; stop and delete with the same variable. `systemctl --user stop` the `herdr-webui-webui-test-<run id>-*` units and `herdr-webui-e2e-<run id>.service` by exact name, then remove the stale `/tmp/hw-cfg-*` and `/tmp/hw-e2e-*` dirs.
- Debug a failing run: the harness keeps the app log in `h.serverLog()` (printed when the app does not start).

## Findings from the first real runs (herdr 0.9.5)

- herdr closes its API socket after every response: one request per connection (`ping`, `session.snapshot`); only `events.subscribe` stays open. The fake herdr in the unit tests had hidden this.
- After `session stop` the events socket closes first; the hub must still end in `stopped` (not `disconnected`).
- Run the suite in the background (`timeout 2400 npm run e2e > out.txt &`) when your shell tool has a short command limit; a full run of the current suite has over 600 tests and a recent full run of 638 tests took about 22 minutes on the development host (1,334 s), and container rows add their timeouts when an image is present.

`openWorkspace` opens the explicit terminals route `#/s/<session>/terminals`, because the home of a session is its Team room (`#/s/<session>`). `#/` is the global Home page and opens no session. No test plants `hw.ui` any more: the Classic design and that key are gone and a stale value is ignored. A test that wants the room goes to `#/s/<session>/room`.

Helpers `openPane` (opens the pane's tab route), `waitMode(page, 'observe'|'control')` (reads `data-mode` of `[data-testid=pane]`), `takeControl`, `typeIn`, `screenText` work on the first pane in `.main`. `guardStreams(context)` is also applied to the proxied test's browser.

## Self-hosting release journeys (lc130)

Real app and real chromium, temp HOME and throwaway herdr sessions unless noted; no live provider. Regular fake pi and stubs are named per row.

| File | Checks |
|---|---|
| `tests/e2e/homepage.test.ts` | Home with 0, 1 and 50 sessions: one tap into a room, Back restores filter and scroll, no terminal or per-session work stream from Home, the real server's needs push, diagnostics and connection loss, and the 360 px phone layout |
| `tests/e2e/home.test.ts` | `#/` is Home, `#/s/<session>` is its room, queue route, push tap (`?reply=<pane>`) focuses the composer without mounting a terminal, and a fresh install starts with the auto palette |
| `tests/e2e/journey4.test.ts` | Setup failures with a sentinel credential (bad credentials, interrupted setup restored, concurrent edit in two browsers); login form then a cold push tap to the exact reply field; Home keyboard, search and owner order; Start from Home; stale catalogue keeps the last list and offers Refresh |
| `tests/e2e/setupwizard.test.ts` | First-run wizard from `deploy/setup.sh web` on a fresh HOME (wizardrig stubs for system tools): hostile Origin refused, all eight steps on a 360 px phone (package install, provider test, sign in, team saved, plan, apply and restart, final checks, test session, first team and lead answer), a desktop rerun, an existing install never opens the wizard, and a failed rerun restores the old configuration |
| `tests/e2e/existingpi.test.ts` | Existing Pi setup: a seeded temp Pi home (login, extension, unrelated settings, pi-intercom), **Use my existing Pi setup**, **Login saved**, reply test **Answered**, Apply and restart, and every seeded Pi file is byte-identical (fake pi and stubs; the fake pi does not read the seeded login and no session is launched) |
| `tests/e2e/cleanhost.test.ts` | Clean host with one API key: finish setup, Solo and Pair start on the chosen model, the sample task runs, a deliverable opens on desktop and at 360 px, and the reported model matches (fake pi, npm and systemd stubs) |
| `tests/e2e/keyjourney.test.ts` | Settings key entry, replace, **Manage connection** and **Disconnect…** in a real browser with a fake pi helper and synthetic sentinel keys; keys stay out of Relay's logs and answers |
| `tests/e2e/mixedproviders.test.ts` | Mixed providers: override one role, add a worker, save and reopen the preset, start on the mix; a model removed from pi's list blocks the saved preset and repair works without silent rerouting (stub team script, fake pi probe list) |
| `tests/e2e/monitoronly.test.ts` | Monitor only: a clean host with an existing session and no Pi login finishes setup without touching pi or provider settings, lands on Home with the existing session, and later visits stay on Home |
| `tests/e2e/failurecases.test.ts` | Failure and safety: a provider that answers without calling the tool says **No tool call** and saves no reply mark; replies without a price read **Price unknown** and are counted, never $0.00; a container team with a chosen default model is refused in the dialog before anything is sent (fake pi and stubs, container-ready state injected) |
| `tests/e2e/localonly.test.ts` | Local-only journey with the **real pi 1.12.0** and a stand-in model server on loopback: list the model, tool test, make it the Relay default, start a Pair, lead answers, server stopped (reply fails where the user looks and the test says so) and server back (the same lead answers); a guard records and refuses every non-loopback connect and lookup. **Skips with one clear line when no managed pi install is found on the host** (`no managed pi install on this host (the journey needs the real pi)`); a skip is not a pass at the release gate |
| `tests/e2e/upgradev060.test.ts` | Upgrade and rollback with the real v0.6.0 code on the same temp HOME: v0.6.0 data, current writes, v0.6.0 starts and drops `modelDefault`, current reads again; launch plan parity with `modelDefault` unset and v0.6.0 restoring a current backup |

Note: `cleanhost`, `existingpi`, `failurecases`, `mixedproviders`, `monitoronly`, `setupwizard` and `journey4` use stand-ins for pi, npm, systemd, the team script or the model list; `localonly` is the file that needs the real pi install. Its network guard preloads node processes only; non-node children are not covered.

## Workspace UI tests (`tests/e2e/ui.test.ts`, plan Task 9)

Selectors: `data-testid` `session-row` (`data-session`, `data-state`), `space-row`, `agent-row` (`data-pane`), `tab` (`data-tab`), `status-bar`, `drawer-toggle`; `.cell[data-pane]` inside `.main`/`.grid`; the rest by accessible name (zoom, "Take control", "Go live", "back to tab layout") and `.cell-head`, `.pane-switcher`.

Harness additions: `Throwaway.splitFixture()` (new tab, 2x2 split, panes in reading order), `splitFixture5()` (plus a fifth pane), `Throwaway.widen(pane, cols)` (pty width via a short controller; herdr's split gives ~57 columns), `Throwaway.tab/workspace`, `h.openWorkspace(page, session?)`, `tabUrl()`, `trackWs(page)` (sent/received WebSocket JSON, used to prove "same stream" and "no reshuffle").
Safety: `openPage()` routes the page's WebSocket and drops any `term.open` for a session that is not a throwaway of this run (`#/` is Home and opens no stream; explicit session routes can); dropped names are in `E2EPage.blocked`.

| Test | Review focus |
|---|---|
| 2x2 tab mirrors four cells positioned like the layout | cells ~50% each, aligned 2x2 |
| single-pane tab shows one full-size framed cell with ONE title bar | exactly one `.cell-head` with the size chip (`N rows`), no Zoom button, >90% of the main area |
| clicking an agent row zooms that exact pane and back restores the grid | `/t/<tab>/p/<pane>`, only that pane, back button |
| zoom keeps control ... see z-42 | 1: same sid (no second `term.open`, no `term.close`), still Controlling, typing works |
| 5-pane tab: 4 live + placeholder, Go live never evicts the controlled pane | 2: LRU made the controlled pane the oldest, still not evicted, never >4 streams |
| text cell in a 2x2 grid: font >= 8px, 150-char line inside the cell | 5; measured on the characters S..E only (the DOM row also holds trailing blanks); needs a monospace font on the box (DejaVu Sans Mono in `~/.local/share/pi-cc-fonts`) |
| herdr `tab focus` does not move the browser view | 4: URL, cells and streams unchanged after tree pushes with a new `focusedTabId` |
| phone width: one pane + switcher, drawer | 5 |
| phone (I1): herdr `pane focus` elsewhere | shown pane, its chip (`aria-pressed`), chip count and stream (no `term.open`/`term.close`) unchanged; a CONTROLLED pane still accepts typing (`i1-42`). The test waits for a tree push that really carries herdr's new `focusedPane` |
| desktop (I1): herdr `pane focus` elsewhere | the `.cell.focused` cell and the live set (and stream count) unchanged |
| `#/s/<s>/terminals` redirects once; `#/` is Home | the terminals route uses `location.replace` (history length, no second redirect after a re-read); `#/` stays at `#/`, shows `home-page` and no `room-page`, and opens no terminal stream |
| 2x2 grid at 1715x660 with ~105x23 panes (regression of frontend 671eb5f) | the user's case: `splitFixture()` + `widen(pane, 105, 23)` (rows are settable now), output in each pane, the 4th pane 150 columns wide with a 148-column line. For EVERY cell the `.term-frame` fills >= 85% of the stage (`.desk`) in its limiting dimension, the edge margin there is <= 16 px, the controls (Take control / History / Zoom) are inside the `.cell`; the three ~105-column cells have font >= 10 px (row height >= 10 px) and the wide cell, which is width-limited, is fitted on its own (smaller font) without shrinking the others (independent fit). Prints `GRID-FILL` with the measured fonts and frame sizes. Fails on 325ff2d (before 671eb5f: 8 px fonts, 81% fill). Opens with `?fill=off`: the tail view is the fallback of the grid, the fill mode is its own test |
| single and zoomed views keep their frame | same fixture: zoom font within 8..22 px, frame inside its stage, back button inside the view; single view font 8..18 px, frame inside its stage, ONE title bar, no Zoom button |
| grid cells show the bottom of the pane (tail view) | same fixture at 1715x660: every cell's `.term-wrap` carries `data-cut` (an integer, "0" = nothing cut); the rows above the clip counted from the `.xterm-rows` children equal `data-cut`; the clip edge lies on a whole row (the offset is a multiple of the row height); the chip text `V of N rows` matches `data-cut` (V = N - cut) and is a button while rows are cut; the last row (the prompt) lies fully inside the clip; the cut is at most 25 % of the rows (except at the 8 px floor); the font is maximal (one step up would overflow the stage width or break the 25 % rule; the cell width and row height at the next font size are measured the way xterm measures them - a hidden span of 32 "W" in the terminal's own font); nothing is clipped horizontally; the frame fills the stage. Prints `GRID-TAIL` with the fonts, cuts, chip texts and sizes. Opens with `?fill=off` (the tail view is the fallback of the grid) |
| the size chip toggles the whole pane and back | the chip is a button while rows are cut (`aria-label` unset, the title names the action); clicking it shows all the rows in the same box at a smaller font (`aria-pressed="true"`, `N rows`, `data-cut="0"` - a cell always carries the attribute) and the font rests (two samples agree); clicking again cuts the same rows; zoom and back keeps the choice (in memory, keyed by the pane); no new `localStorage` key. Opens with `?fill=off` (the size chip belongs to the tail view) |
| a controlled pane whose cursor is in the cut rows shows the marker | a 40-row pane (many rows cut): the `cursor-hidden` chip ("cursor hidden above") appears while the pane is controlled and the cursor row lies in the cut, and not for a pane whose cursor is at the bottom. Opens with `?fill=off` (the marker belongs to the tail view) |
| single and zoom have no cut and no toggle chip | no `data-cut` on `.term-wrap`, the size chip is a plain span (`N rows`), no toggle button |

`scripts/shoot-ui.mts <outdir>` (run with `timeout 300 node scripts/shoot-ui.mts <outdir>`) writes `sessions.png`, `grid-2x2.png`, `single.png`, `zoomed-agent.png`, `new-session-dialog.png`, `sidebar-narrow.png`, `sidebar-wide.png` (1400x850) and `grid-fill.png` (1715x660, 2x2 of ~105x23 panes) and `grid-tail.png` (the same grid in the tail view: the bottom of every pane, the first cell switched to the whole pane) and `phone.png` (390x800) from a throwaway session with simulated agents (`pane report-agent`). It writes `palette-light.png`, `palette-dark.png` and `palette-contrast.png` (the settings panel over the grid, 1400x850) and `palette-light-phone.png`, `palette-dark-phone.png` and `palette-contrast-phone.png` (the same sheet as a full-screen 390x800 phone) as well, and puts the palette back to auto before it stops.

## Settings panel and color palettes (`tests/e2e/settings.test.ts`, settings plan Task 8)

Selectors: `data-testid` `settings-open` (the entry in the sidebar footer), `settings-panel` (the `role=dialog` overlay outside `.shell`), `settings-close`, `settings-status` and the radio cards `palette-auto` / `palette-light` / `palette-dark` / `palette-contrast` (each with a preview element carrying its own `data-palette`).

Harness additions: `Harness.configDir` (the app's config dir, where `settings.json` lives), `startHarness({ settingsFile })` (seeds a `settings.json` before the app starts, e.g. a corrupt one) and `guardStreamsDroppable(context)` (like `guardStreams`, but the intercepted sockets can be dropped on demand: the browser's offline mode does **not** close an open websocket, so a reconnect can only be tested by killing the socket).

Every test that changes the palette puts **auto** (the default) back in a `finally` block: the config dir (and with it `settings.json`) is shared by the tests of one file.

The row **c2** belongs to the alert-delay change: the delay is a second server setting, stored in the same `settings.json` next to the palette.

| Test | Review focus |
|---|---|
| a: the panel opens over a controlled pane | 2: `.shell` is `inert`, the panel is outside it, the terminal keeps its mount, its lease and its size (no `term.open`/`term.close`/`term.resize`), typing and clicking behind the panel send nothing, `z` does not zoom, the real pty size is unchanged |
| b: a palette recolours the page and the open terminal | `data-palette`, the computed `--bg`, one `theme-color` meta with the palette's color, the radio group's `aria-checked`, the card's preview, the terminal's xterm background/foreground (read from the painted element and `.xterm-rows`), no resize and no reconnect. Opens with `?fill=off`: with the fill mode on, the app's own resizes would blur "no resize" |
| c: the palette survives a reload and is in the served page | `settings.json` holds it, `GET /` and an unknown path carry it in the raw HTML (no flash), a reload keeps it and starts with the panel closed |
| c2: the alert delay (Notifications > Wait before alerting) persists across a reload and a second page follows it live | the row is a radio group (`data-testid` `delay-0` … `delay-15`), the default is 2 min, a click saves it in `settings.json` (`alertDelay`), a second page follows it live without sending a `settings.set`, ArrowRight selects and saves the next chip, a reload keeps it, no inline style (no CSP violation). The `finally` block puts the delay back to 2 min |
| d: Esc and Back close the panel, a navigation or a vanishing tab closes it | the route never changes, a hashchange closes the panel, a tab that disappears under the panel makes the app redirect and the panel close, a reload with the panel open leaves the app where it was (the extra history entry without the marker makes that Back press a no-op) |
| e: a second device follows the change live | a second browser context follows the palette over the websocket, also after its socket was dropped and reconnected (the subscription is replayed) |
| f: on a phone the entry is in the drawer | 390 px with a touch context: the entry is hidden until the drawer is open, the sheet is full screen, the radio cards are >= 44 px, closing gives the focus back to the drawer toggle |
| g: the panel works with the keyboard | the arrow keys move **and** select, Enter and Space keep the selection, no new `localStorage` key |
| h: a corrupt `settings.json` starts auto | a second harness with a corrupt file: the page is auto, the server is alive and lists the sessions, one journal line without the content of the file |

## Session lifecycle, sidebar and frames (`tests/e2e/lifecycle.test.ts`, lifecycle plan Task 10)

These tests use the REAL lifecycle: the app starts herdr servers as transient systemd user units (`herdr-webui-<name>-<8 hex>.service`, needs a user manager: `systemctl --user` must work) for throwaway names `webui-test-<run id>-e2e<alnum>` only.

**How the stub `pi` gets in** (`docs/spike-lifecycle.md` d/d2): `agent start --kind pi` types the bare word `pi` into the pane's interactive bash and waits until the foreground process is named `pi`; the user's `~/.bashrc` aliases `pi` to the real launcher, so `sessionPath` cannot inject a stub. The harness therefore runs the app with
`HOME=<temp>/home` (its `.bashrc` puts `tests/e2e/stubs` first, no alias, prompt `e2e$`; `.profile` sources it) and `XDG_CONFIG_HOME=<temp config dir>` (`configRoot` in the harness; the test process sets it for itself too), so `herdr session list` shows these sessions only with that variable set
(the app's config-root rule since fix round 3: XDG when absolute, else `$HOME/.config`, for socket checks and session dirs alike; before it, a HOME different from the XDG dir failed every new session at the ping step). The config sets `sessionNamePrefix: "webui-test-"` and `sessionPath` = stubs dir first.
`tests/e2e/stubs/pi` appends a line to `$HOME/pi-started` (`h.piStarts()`), prints a marker and runs `sleep 600` as a CHILD (an `exec` would never become ready). If `$HOME/pi-mode` contains `stuck` (`h.setPiMode("stuck")`) it `exec`s `sleep 80` instead: herdr never sees pi ready and the lifecycle's 75 s agent step ends in `failed: timeout`.

**Parallel runs:** every `node --test` process (so every test file, and `scripts/shoot-ui.mts`) has its own `RUN_ID` (8 hex digits, `harness.ts`); the app's `sessionNamePrefix` is `webui-test-<RUN_ID>-`, all throwaway names (`throwawayName()`) and the guard (`guardSession`, the stream guard in `openPage`) accept only that prefix, units are listed and stopped by their EXACT names (never a glob), and the "nothing left" test and the sweep only look at the run's own prefix. Two `npm run e2e` (or an e2e and the screenshots) can therefore run side by side on one host without killing each other's sessions; tested in 2 parallel pairs when the suite had 38 tests. Leftovers of a hard-killed run: see Troubleshooting.

Harness additions: `h.home`, `h.mkdir(name)`, `h.piStarts()`, `h.setPiMode()`, `h.sessionList()` (name -> running/default), `h.herdr(name, ...)` (for sessions the app started), `h.testUnits()`, `h.sweep()`. Cleanup (`stop()`, exit and signal handlers) sweeps the sessions of THIS run (unit stop by exact name, `session stop`, `session delete`); other names, including other runs' sessions, are never touched. The lifecycle has a global 2 s cooldown (and 250 ms after an in-mutex refusal): the tests wait `GAP` (2.4 s) before each lifecycle operation.

| Test | Checks / review focus |
|---|---|
| new session: dialog -> progress -> opens the tab | steps `starting server`..`starting pi` and the sidebar `session-pending` row appear, the dialog closes on done, the route is the new session's tab, the row is running, the stub started once in the chosen directory, one unit, herdr sees agent `pi`, no console/CSP errors |
| existing name is refused (exists) | the dialog pre-checks the list; the server answers `failed/exists` for a web-started and for a terminal-started session, a name without the prefix is `forbidden`; unit, session dir and panes of the existing session untouched (Focus 1) |
| symlinked directory | `This directory resolves to <real path>`, nothing started until `Use this path`, the session's cwd is the resolved path |
| start a stopped session | stop (typed name) then Start from the row menu: same hash, same tabs and pane ids, no new `pi` start, a new unit |
| delete | running row has no Delete and the server refuses it (wrong and right typed name); stopped: typed name required, session dir and list entry gone |
| default has no Delete | read only: the menu of the session flagged `default` has no Delete; Escape closes the row menu |
| two browsers, same name | exactly one `done`, the other `busy`/`exists`; one unit, the winner keeps running (Focus 1) |
| stuck pi | `stuck` stub: a second create is `busy`, stop of another session still works meanwhile (stop bypasses the mutex), after 75 s `failed/timeout`, the new session, its unit and dir are gone, a later create works (Focus 2) |
| sidebar | drag (+120 px, stored as one number, survives reload), ArrowLeft/Right 16 px, Home 180 / End 520, double-click resets and removes the key, garbage / huge / negative stored values, 50vw bound, no other localStorage key (Focus 5) |
| full-width line | a 250-column line (pty widened to 250) in single and zoom at 1920 and 1400 px: the `E` is inside the frame's scroller or reachable by scrolling it, never silently clipped (Focus 4). `?fill=off`: with the fill mode the single view would resize the real pane to the stage |
| window grows -> text grows | font at 900x650 < font at 1800x1100, shrinks back, frame inside the window (`?fill=off`: with the fill mode the font is fixed at 14 px) |
| grid 2x2 at 1400 with a 250-column pane | Zoom / Take control / title bar / Release lie inside their `.cell`, controlled frame has `data-mode=control` and a visible `.pill-control` "Controlling" (`?fill=off`: this is the manual control in a cell) |
| phone: no resize handle | at 390 px the sidebar has no `sidebar-handle` |
| nothing left | after `h.stop()`: none of this run's units, sessions, `--session <prefix>` processes, and the temp dir is gone |

## Unit mode (`tests/e2e/unit.test.ts`, final fix wave)

`startHarness({ unit: true })` starts the built app as a transient user SERVICE `herdr-webui-e2e-<run id>.service` with the directives of `deploy/herdr-webui.service`: `NoNewPrivileges=yes`, `TasksMax=200`, `MemoryMax=1G`, `KillMode=control-group`, `TimeoutStopSec=20`, `Restart=on-failure`/`RestartSec=3`, `WorkingDirectory=<repo>`, PATH `~/.local/bin:<node dir>:/usr/local/bin:/usr/bin:/bin`, plus the run-scoped config, the temp HOME and `XDG_CONFIG_HOME`. The app's log is the unit's journal (`h.serverLog()`); `h.restartApp()` (`systemctl --user restart`) and `h.killApp()` (SIGKILL of the whole unit, Restart=on-failure revives it) wait until the app answers again and invalidate the cached login. The unit is stopped (and `--collect`ed) by `stop()` and the exit handlers.
The lifecycle's ownership proof (`/proc/net/unix` listener row, the unit's cgroup, `/proc/<pid>/fd`) only runs for real here; the plain-child runs of the other files never exercised it under the app's limits.

| Test | Checks |
|---|---|
| hardened unit | `systemctl show`: active, `NoNewPrivileges=yes`, `TasksMax=200`, `MemoryMax=1073741824`, `KillMode=control-group`, `Restart=on-failure`; `/proc/<pid>/status` has `NoNewPrivs: 1` |
| new session under NoNewPrivileges | dialog -> done (the proof passed; a failed proof would answer `exists`), stub marker in the chosen dir, `session_new ok` audit without cleanup, no EACCES/EPERM in the journal, the session's own pane shows `NoNewPrivs:0` (sessions are separate units without the flag, `sudo` works) |
| /proc readability probe | `tests/e2e/stubs/procprobe.mjs` runs in a transient unit with `NoNewPrivileges=yes`, `TasksMax=200`, `MemoryMax=1G`: reads the LISTENING row for the session socket, the main pid's `0::` cgroup line, `cgroup.procs` and `/proc/<pid>/fd` links: no errors, the listener inode is held by a process of the session's cgroup (printed as `PROC-PROBE {...}`) |
| stop, start, delete | through the browser against the unit-mode app |
| app restart keeps sessions | `systemctl --user restart` while a web-started session runs: its unit, MainPID and the agent process are unchanged, no new pi, the new app process lists it and can stop it |
| graceful restart during a create | SIGTERM goes to the app's whole cgroup, so the in-flight `herdr agent start` dies: the create fails `agent_unavailable`, the restart takes well under `TimeoutStopSec`, and the half session is cleaned up (session, unit, dir gone) |
| crash (SIGKILL) during a create | no cleanup is possible: the half session (running unit, one pane, stuck stub) stays; the restarted app shows it in the sidebar, a new create works at once (free mutex), and the half session can be stopped and deleted through the UI |
| nothing left | app unit, session units, sessions, processes and temp dir of the run are gone |

A full `npm run e2e` now takes about 20 to 25 minutes (over 600 tests; the stuck-pi test alone waits 75 s for herdr's agent timeout, and container rows with an image add several minutes).

## Fill mode (`tests/e2e/fill.test.ts`) and the pane size (`tests/e2e/keepsize.test.ts`) [lc120]

The fill mode is ON by default (owner's decision of 2026-12-27): every grid cell and the single and zoom views hold the pane's control lease
underneath (the UI stays observe) and resize the REAL pane to exactly what their stage shows at a fixed font (14 px in grid cells; the chosen
Text size or 14 px in single and zoom). It works on every device: desktop, phone, tablet, narrow window and zoom. The device in use sets the
size (a size ask carries `fill: "use" | "idle"`); an idle device gives way, a device where Take control was pressed is left alone, and a
waiting device asks once and then waits for `term.fit free` or its owner's use without a timer. On a desktop panes never get fewer than
80 columns; on a phone or tablet there is no 80-column minimum (32-column floor, Auto = 14 px). `?fill=off` turns fill off in every view and
falls back to the tail view.
`tests/e2e/fill.test.ts` drives it against a real herdr session; every pane's real pty size is read from `/proc` (`ptySize`), the sent
`term.resize` messages, the WebSocket frames (`term.control` with `fill`, `term.fit`, no plain Take control or takeover unless asked) and the
app's `fit_resize` / `take_control` audit lines are the witnesses.

| Test | Checks |
|---|---|
| grid 2x2: every cell fills its stage 1:1 | the four cells of a 2x2 grid at 1715x660: the font is 14 px, `data-cut="0"` (no row is cut), no scrollbar, the cell stays `observe` without a "Controlling" pill, the frame fills the stage to within one cell/row, the REAL pty of every pane is exactly the size the app sent, and the app's `fit_resize` audit says the same |
| Take control in a filled cell | no `term.resize` is sent on take, the pty size does not change, typing works; after Release the cell takes the lease again and re-fits by itself (a new resize, the same size) |
| a pane held by another browser | the second browser (with `?fill=off`) holds one pane with Take control: that cell stays observe with the note "Another browser controls this pane.", the other cells fill; the waiting browser asks **once** for the held pane and stays silent for 12 s (no retry timer), then `term.fit free` after Release makes it ask once more and fit the pane |
| the single view fills on a desktop, a touch phone and a narrow desktop window | one-pane tab at 1715x660 resizes the pty to the stage at 14 px, no cut, observe; a 390x844 touch phone fills to 40..50 columns at 14 px and stays observe without a Controlling pill; an 800x600 fine-pointer window also fills and changes the pty |
| a touch context (coarse pointer) at 1400 px | a `hasTouch` context (the page really is `(pointer: coarse)`): the four grid cells fill and resize the real panes at 14 px, `data-cut="0"`, observe without a Controlling pill, every real pty matches the last resize |
| phone 390x844 | the single view fills the real pane to 40..50 columns at 14 px, at least 12 rows, pty matches the last resize, the UI stays observe (no control mode, no Controlling pill, no `term.input` or `term.takeover`), Take control is enabled and no fitted-elsewhere hint shows |
| two devices | the desktop fills first; the phone opens after the 2 s hold, takes the size and the desktop shows "Fitted to your other device. Tap or click to fit it here."; after a Shift key the desktop takes its size back; 10 s without any input sends no `term.control`, `term.resize` or `term.takeover` from either page; a tap on the phone gives it the phone size again; closing the phone page sends `term.fit free` and returns the desktop to its own size without a click and clears the hint |
| desktop Take control | the desktop presses Take control; the phone's size ask gets "Another browser controls this pane." with **Take over**, one size ask and no retry for 3 s, no `term.resize`/`term.takeover`/`term.input`, the pty stays the desktop's size, the phone stays observe and the desktop stays control without a Take over offer |
| phone keyboard | on a 390x844 touch phone the command-menu search field (`cmd-input`) is focused and the viewport height shrinks to 420: no `term.resize` is sent, the pty stays, the row with the cursor text (`CURSOR-MARK`) is inside the visible desk, and growing back to 844 sends nothing and keeps the size |
| turning a phone; zoom and back | with Take control on the touch phone, turning 390x844 to 844x390 sends exactly one resize: more columns and fewer rows, following the new stage (not the portrait rows). On a desktop grid, zoom sends one resize with more columns than the cell, and back sends one resize restoring the cell's fill size |
| tablet 1024x768 with touch | a `hasTouch` 1024x768 context: the 2x2 grid cells fill at 14 px, each 32..60 columns and at least 12 rows, pty matches, `data-cut="0"`, observe without a Controlling pill |
| review P1: real mouse down/up Take control (0, 100, 200 ms) | a 2x2 desktop grid cell and the phone (showing the same pane) are used; after the 2 s hold the phone holds the size and the desktop cell shows the fitted-elsewhere hint. The desktop clicks **Take control** with a real `mouse.down` / `mouse.up` at one point 0, 100 and 200 ms apart (a press only counts as use when it ends, so the header stays put while the mouse is held): a `take_control` audit line without `fit` (a real lease, not a size lease), no `take_control_refused`, no "Another browser controls this pane." note and no Take over, typed output lands in the pane. On Release either the in-use desktop cell or the waiting phone gets the pane (the deferred P2-3 race; nobody is left without a size); the phone ends holding its own size (a tap after the 2 s hold if the desktop cell won), no hint, and the desktop cell is observe |
| `?fill=off` | the grid takes no lease, sends no `term.resize` and leaves every real pty at its size (the tail view stays the fallback) |
| a window resize is one debounced resize per cell | three viewport sizes in a row (a drag): every pane is resized at most twice and its real pty matches the last resize |
| the state badge is visible in the grid cells | a pane that reports an agent status shows the pill ("working") in its cell header (and it is not the "Controlling" pill) |

`tests/e2e/keepsize.test.ts` proves that a control start keeps the pane's REAL size: a throwaway pane whose pty is 173x31 (set with herdr's own
control) stays 31x173 after "Take control" and after a Release plus a second "Take control" (the layout estimate is 119 columns there, so the
test would fail without the fix), and the app's audit lines for those takes say `size_source=pty`. It opens with `?fill=off`, because with the
fill mode ON the single view resizes the real pane on purpose.

## Push notifications (`tests/e2e/push.test.ts`)

**No network, fake subscriptions.** The page gets a stubbed `PushManager` and `Notification`, and the subscriptions use a fake (non-curve)
`p256dh`, so no request ever leaves the host: nothing reaches Apple or Google and no real push is sent.

Harness addition: `startHarness({ config: {...} })` spreads the given object into the app's `config.json` **before** the harness's own keys
(`port`, `cookieSecure`, `herdrBin`, `sessionNamePrefix`, `sessionPath`), so the harness keys win. The push tests use it to set a
`pushSubject` (e.g. `startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" } })`) or an `allowedOrigins` without an `https:`
entry. All harnesses of one test file share the run id and `stop()` sweeps every throwaway of the run, so two harnesses in one file run one
after the other (the file stops the default harness inside its first test, then starts the `pushSubject` one). The push tests also seed the
settings file (`settingsFile`) with the alert delay `0` ("Right away"), because the default 2 min would outlast the test.

| Test | Checks |
|---|---|
| a: no https origin and no `pushSubject` | the settings row says the server is not set up for push, the switch is disabled, the test button is gone, no `push.add`, the journal has `push_unavailable` |
| b: unsupported, needs-install and denied | the three states of the notifications row (an iOS tab without the Home Screen, a browser without push, a blocked permission) |
| c: subscribe, reload, switch off, subscribe again, test button | one `push.add` (87/22-char keys, `userVisibleOnly`, 65-byte key, permission asked before `subscribe`); On survives a reload; switching off sends `push.remove` then unsubscribes; after subscribing again the test button sends one `push.test`, the fake key cannot be delivered so the row shows its error state (no page banner) and the journal has `push_sent kind:test failed:1`; a `push.test` from another connection right after is refused with `limit` (the test cooldown is server-wide); no endpoint or key in the journal |
| c2: logout-all | the device is Off afterwards, `push.json` is empty and the app does not subscribe by itself |
| d: the alert path | with a subscription, `report-agent` working -> idle on the lead pane gives one `push_dropped {why:"viewing"}` and no `push_sent` while the page views that tab (retried once); after a hidden `visibilitychange` the next cycle gives a `push_sent` `kind:finished devices:1 failed:1`, and the journal never contains the endpoint or a key |
| e: the view frames | `{t:"view", session, tab}` on the lead's tab route, `{t:"view"}` after a hidden `visibilitychange`, the tab again when visible and the owner interacts. There is no "off a tab route" step: `#/s/<session>` resolves to a tab at once, while `#/` is Home and reports no tab (that rule is unit-tested in `web/src/viewreport.test.ts`) |

The page stubs force `document.hasFocus()` to true in d and e (headless focus is not guaranteed; the view reporter only reports a focused page).

## Reply box (`tests/e2e/reply.test.ts`)

**No network.** The fixture is a pane running a process literally named `pi` (a symlink `pi` -> `cat` in a temp dir, started by its full path as `<dir>/pi -v` so the bytes are visible), marked with
`herdr pane report-agent <pane> --source e2e-reply --agent pi --state idle|working|blocked` (one new tab per fixture). herdr only accepts a
prompt when the agent is the pane's foreground process, judged by its name, so a bare `cat -v` pane would be refused (`agent_not_ready`);
the plain shell case is the throwaway's first pane. The tests run with **`?fill=off`**
(`openPane(h, page, { pane, fill: "off" })`): the fill mode takes the control lease, and the reply box must work without it.

All the prompts of the file share **one** login, and the server allows 1 per 1.5 s and 6 per minute per login (refusals included), so the
file spaces its prompts with a `pace()` helper (test f breaks the spacing on purpose with two raw connections of the same login). The file
therefore takes a few minutes.

| Test | Checks |
|---|---|
| a: Reply -> type -> Send puts the text into the pane, no lease, the draft is gone afterwards | the marker appears in the pane, the dialog closes the moment the delivery is confirmed (no "Sent" pause), reopening shows an empty draft, the page stays read-only (`data-mode="observe"`, no `Controlling` pill) and no `term.input`/`term.control` goes over the websocket |
| b: line breaks follow PROMPT_PASTE | while it is false a line break becomes a space in the pane and the dialog says so |
| c: the textarea has the focus, typing sends no terminal input, Esc keeps the draft | `document.activeElement` is the textarea right after the Reply click, no `term.input` is sent, Esc closes the dialog and the draft is there on reopen |
| d: blocked and working panes refuse, a plain shell has no Reply button | Send is disabled with the reason, a raw client gets `blocked`, the pane text stays unchanged |
| e: a wrong gen or a wrong instance is not_found and types nothing | nothing is typed into the pane |
| f: two prompts within 1.5 s from one login: the second is `limit` | the rate limit holds per login, not per connection |
| g: prompt_sent carries chars and result; the marker is in no log, no received frame, no console line | the journal has the `prompt_sent` lines, the marker appears only in the request frame |
| h: on a 390 px phone the dialog is a bottom sheet and the textarea is at least 16 px | the dialog's bottom edge touches the viewport bottom, the computed font-size of the textarea is >= 16 px |
| j: the `r` shortcut opens the reply dialog of the FOCUSED pane | in a **two-pane grid** the second pane is focused by a click on its header; the plain `r` opens the dialog **on that pane** (not on the other one), the textarea has the focus and the `r` was **not** typed into it; Esc closes the dialog |
| k: typing `r` inside the textarea types it | the textarea holds the `r`, no second dialog opens and no `term.input` goes over the websocket (nothing is swallowed) |
| l: the `r` is refused where it must be | the Reply button carries `aria-keyshortcuts="r"` and the title "Reply (r)"; **Shift+R** and **Ctrl+R** do nothing (Ctrl+R is dispatched to the page, because the browser would reload on it); a **plain shell pane** (no agent status) does nothing; with the **settings panel open** nothing behind it reacts; a terminal **under control** gets the `r` (a `term.input` frame) and no dialog opens |
| m: holding `r` (the auto-repeats of a held key) opens the dialog and types nothing | the first keydown opens the dialog, the repeats (`repeat: true`) are swallowed while the draft is empty and the textarea stays empty |
| n: with the History overlay open, `r` does not open the reply dialog | the overlay stays open and no reply dialog appears (the focus is on the body) |
| o: the `r` works after the pane was selected by clicking its TERMINAL BODY (read-only) | in the **two-pane grid** the **body** of the second pane is clicked (the `.xterm` screen, not the header and not the Reply button) and then `r` is pressed: the dialog opens **on that pane**, the textarea has the focus and the `r` was not typed into it; `Esc` closes it and `r` opens it again. (The click focuses xterm's helper textarea inside `.xterm` - in a read-only pane nothing typed goes there, so the shortcut must still work) |
| p: a controlled pane still gets the `r` | after **Take control** the body of the pane is clicked and `r` is pressed: the key reaches the terminal (a `term.input` frame) and no dialog opens |

## The last message of the agent (`tests/e2e/lastmessage.test.ts`)

**No network, throwaway session only.** The Reply dialog shows the END of the pi session file of the pane. The file is **planted**: the fixture
(`tests/e2e/pifixture.ts`, `plantedPane`) writes it under the app's own sessions root (`<h.home>/.pi/agent/sessions`, the root 0700 and inside the home, the
file 0600 - the reader's rules) and reports it to herdr with `herdr pane report-agent-session <pane> --source herdr:pi --agent pi --seq N
--session-start-source startup --agent-session-path <abs path>`. Three traps (`.herdr-team/reports/lc61-x1.md`): the pane must run a foreground process named
`pi` (or herdr drops every report of that pane silently); only the official source `herdr:pi` may carry a path and one source owns the pane; and **every
later state report must repeat `--agent-session-path`**, or the path is wiped again. The plain `--source e2e-reply` fixture can never carry a path - that is
case d below. One planted pane per case; the one prompt of the file (case d) is spaced with `pace()`.

| Test | Checks |
|---|---|
| a: the block shows the END of the last message, above the chips, with the age and a Show all toggle | a 9-line message shows its last 5 lines (the first line is cut away), the label is "Last message, just now", the block sits **above** the quick replies, "Show all" shows the whole message and "Show less" collapses it again |
| b: a short last message is shown whole and has no toggle | a 2-line message is shown whole (no "…") and there is no toggle at all |
| c: an idle note (custom_message) does not reset the last message | the file holds a user turn, an assistant turn ("old words") and a `custom_message`: the block still shows "old words" |
| d: a pane without a session file shows no block and Send still works | the app answers `no_conversation` (a `lastmessage:` error frame), there is **no** `reply-last` element at all, Send is enabled and the prompt reaches the pane |
| e: hostile text stays text | `<img src=x onerror=...>` is shown as text (no element, no script), the ESC is gone, no console error and no CSP violation |
| f: on a 390x700 phone the composer works at once and stays inside the viewport with the block expanded | the textarea has the focus and takes text while the block is there, and with the block expanded the textarea and Send are inside the viewport |
| g: the pane turns idle -> the block shows the new message (one re-ask) | the pane is `working` when the dialog opens; a new assistant turn is appended to the file and the pane turns idle (1.7 s later: the client re-asks 1.5 s after the first ask, the server's cooldown is 1 s per pane): the block shows the new text |
| h: a message longer than the server's 4000 units keeps its END | a 4400-unit message shows its last lines ("LM-END" is there, "LM-START" is gone), also expanded |
| i: the collapsed block opens at the end of a long paragraph | on a 390x700 phone a one-paragraph message of ~390 chars **overflows** the collapsed block (`scrollHeight > clientHeight`), its **end** is in view (the last line's rect lies inside the block's own rect), its **start** is scrolled out of view (the same rect test), and there is **no** toggle (the paragraph fits the preview) |

## Scroll history view (no e2e file yet)

The scrollable history view (the **History** button of a pane) has **no e2e file**: it was built as a spike and only unit-tested (the server
filter, the helpers). Nothing in this document contradicts it - the `pane-history` button that the grid test measures is still the button
that opens it, and the old plain text popup is no longer reachable from it.

A future e2e file would open the **History** button of a pane that printed known lines, assert that they appear with their colours, that
the view stays put while the pane keeps printing, that **Live**/Esc/the button return to the live view, and that no terminal input is sent.

## Session order (`tests/e2e/order.test.ts`) and tab rename (`tests/e2e/rename.test.ts`)

**No network.** Both files work only on **throwaway sessions** of the run (the rows and tabs are filtered by the run's prefix; a real session's
row, menu or stop button is never touched) and on the **harness app's own `settings.json`** (the order is stored there) and on the labels of
throwaway tabs. Nothing of the owner's own machine is read or written. The order file is written by the store at most once per second, so the
file lags the memory a little: the tests poll it for a few seconds. One login means 2 orders per second and 30 per minute, and 10 renames per
minute and 1 per second, so a `pace()` helper spaces the sends.

| Test | Checks |
|---|---|
| order (a): Edit order shows plain rows with move buttons; moving B above A and Done stores the order | in edit mode the rows are not links and have no menu, the ▲/▼ buttons are at least 44 px, a moved session stands where it was put and `settings.json` holds `sessionOrder` with the names |
| order (b): the order survives a reload and a blocked session does not float above it | after a reload the order is the same, a `report-agent --state blocked` pane in a session does not lift it above the order, the badge still shows |
| order (c): a second page follows live, a page in edit mode keeps its draft until its own Done | the second page follows the change live, a page in edit mode is not moved by the incoming order |
| order (d): Reset to automatic stores an empty order and the rows return to the automatic order | `settings.json` holds `sessionOrder: []` and the rows go back to the automatic order |
| order (e): duplicates, 201 names and an extra key are bad_request; a third order inside one second is limit; the stored order stays | the refusals change nothing on the server |
| order (f): the audit has settings_change {key, count} and never a session name | the journal has the `settings_change` lines with `key: sessionOrder` and `count`, and **no session name** in them |
| order (g): on a 390 px touch phone the entry is in the drawer, the buttons are 44 px and the focus follows the moved row | the Reorder button is reachable through the drawer, the buttons are at least 44 px, the focus goes back to the moved row's button |
| rename (a): the pencil opens a focused field with the name selected; Enter saves, herdr and a second page show it | the field replaces the link with the name selected and focused, herdr's own `tab list` shows the new name, a second page shows it live, exactly one `tab.rename` frame goes out |
| rename (b): a double click on the ACTIVE tab opens the field, on an inactive tab it only navigates | on the inactive tab it navigates and opens nothing |
| rename (c): Esc cancels with no frame and does not close the phone drawer | no `tab.rename` frame goes out and the drawer's own Esc handler does not fire |
| rename (d): an empty or whitespace name keeps Save disabled; a raw client sending one gets bad_request with the tab ref | ✓ stays disabled, a raw client gets `bad_request` |
| rename (e): another tab's name in another case keeps the field open with the reason and the text | the field stays open with the reason, the text is kept |
| rename (f): hidden characters are stripped, 41 code points are bad_request, a wrong instance is not_found; nothing else changes | a name with zero-width, bidi and tag characters around `ab` is stored as `ab`, herdr changes nothing else |
| rename (g): a status flip leaves the typed text alone; closing the tab closes the field with the notice | a tree push leaves the typed text alone, a tab closed under the field closes it with a notice |
| rename (h): two renames inside one second from one login: the second is limit | the rate limit holds per login, not per connection |
| rename (i): the terminal never takes focus while the field is open, also on a controlled pane and after a re-grant | the terminal keeps the focus away from the field |
| rename (j): tab_rename carries chars and result; the label is in no log, no console line and no non-tree frame | the journal has the `tab_rename` lines with `chars` and `result`, the marker is in no log, no console line and no received frame (the tree frame legitimately carries the tab's new name) |
| rename (k): on a 390 px touch phone the pencil and the check/cancel buttons are 44 px and the input is at least 16 px | the pencil and the ✓/✕ buttons are at least 44 px, the input's computed font-size is at least 16 px |

## Text size (`tests/e2e/textsize.test.ts`)

**No network, throwaway session only.** The file drives the real app against a throwaway herdr session and reads the **real pane size** with the
harness's `ptySize` (herdr's own `pane process-info` -> the foreground pid -> `stty`), never from the app.

The three storage assertions of the older files (`settings.test.ts`, `ui.test.ts`, `lifecycle.test.ts`) now allow the two text size keys beside
`hw.sidebar`: `["hw.sidebar", "hw.uitext", "hw.termtext"]`. They still assert that **nothing is written at startup** - the keys appear only
after a real choice.

| Test | Checks |
|---|---|
| a: choose Large | `<html data-ui-text="large">`, a reload keeps it, a second browser context stays Default, `localStorage` holds `hw.uitext`, and the storage was empty before the first choice |
| b: a fixed terminal size in the fill single view | 18 px changes the **real** pane size, never below 80 columns, Auto restores the old size |
| c: a bigger interface text in fill mode | the pane is resized as well (the panel says so) |
| d: a 390 px touch context at 16 px | the phone fills the real pane at 16 px (32..50 columns, at least 12 rows), the pty matches the last `term.resize`, the terminal, desk and page do not scroll sideways, the frame fits the desk, the UI stays observe, and the extra keys still show 7 buttons at least 44 px wide after Take control |
| e: Extra large | at 390 px and at 1100 px: no page overflow, every top-bar child fits inside the bar, the sidebar and the tab strip stay in their boxes, `--tap` stays at least 44 px |
| f: a garbage stored value | `hw.uitext` = "nope" gives Default and no exception in the page console |

## Quick replies, snooze and usage alerts (three new e2e files)

Three new files, all with **no network**:

- `tests/e2e/quickreplies.test.ts` - the **helper** `tests/e2e/pifixture.ts` (extracted from `reply.test.ts`, which keeps its own copy) gives the `pi`-named process fixture: a symlink `pi` -> `cat` started by its full path as `<dir>/pi -v`, marked with `herdr pane report-agent ... --source e2e-reply --agent pi --state idle|working|blocked`, plus a `pace()` helper. The panes open with `?fill=off` (the fill mode would take the lease). One login may send 1 prompt per 1.5 s and 6 per minute and write 2 settings per second and 30 per minute, so the prompts and the puts are spaced. Every test that changes the list puts the starters back in a `finally`; **(f) needs its own harness (a seeded settings file) and runs LAST** (the two harnesses share the run id and `stop()` sweeps the run's throwaways).
- `tests/e2e/snooze.test.ts` - one harness for the whole file with the alert delay `0` (the default 2 minutes would outlast the test) and a **fake device**: an endpoint on an allowlisted host with a `p256dh` that is not a curve point, so the sender fails in the encryption step **before any request** (`push_sent devices:1 failed:1`). The lead alert is a `report-agent --state working` then `--state idle` cycle. **The notifier keeps a 30 s cooldown per (pane, class) after a sent alert, so every test that expects an alert uses its own lead pane** (a new tab with a shell pane marked as an agent). **The notifier also watches the owner's real sessions: a real lead finishing inside a window below can add a `push_dropped` or `push_sent` line of its own**; the assertions are written so that a foreign line cannot make a test pass for the wrong reason, except in (b), where the window is short and the risk is accepted. **The logout-all test (e) removes every push subscription and invalidates the login, so it runs LAST.**
- `tests/e2e/usagealert.test.ts` - **every test starts its own harness app** (a fresh detector memory, a fresh 3-per-hour cap, its own push store), one after the other (they share the run id and `stop()` sweeps the run's throwaways). The app runs with `HOME=<h.home>`, so its Claude cache file is `<h.home>/.cache/herdr-webui/claude-usage.json`: the **harness's own** file, never the owner's. No key file is configured, so Ollama is never contacted. The fake device has a valid-looking endpoint on an allowlisted host but a `p256dh` that is not a curve point, so nothing leaves the host (`push_sent ... ok:0 failed:1` is the proof). Only the `kind: "usage"` lines are looked at, so a foreign finished alert changes nothing.

| Test | Checks |
|---|---|
| quick replies (a): a fresh config shows the four starters; a tap sends the text, keeps the draft and the page read-only | the four starters as chips, a tap puts the text into the pane, the dialog closes the moment the delivery is confirmed (no pause), the draft typed beforehand is still there, the page stays read-only (no controller badge, no `term.input`), exactly one `pane.prompt` frame |
| quick replies (b): a second chip within 1.5 s is refused and the pane shows only the first | two pages of one login each tap a chip at once: the refusal (on one of them) reads "Too many prompts. Wait a moment.", the pane holds exactly one of the two texts |
| quick replies (c): a working and a blocked pane disable every chip and the dialog says why | the chips are there but disabled, the dialog's own reason line names the state |
| quick replies (d): the editor adds, moves and deletes; it persists, follows live, flags duplicates and holds at 12 | Enter commits a new row, a move changes the order, the list is in `settings.json` and survives a reload, a second page shows the new chip live, a duplicate is flagged and nothing is saved, the 13th Add is disabled, a typed draft is not overwritten by another page's change, deleting every row saves `[]` and the chip row disappears on the other page |
| quick replies (e): U+202E is stored without it and the chip shows the stored text; !ls and 201 units are bad_request with the key ref | the hidden character is gone in the stored list and in the chip, `!ls` and a 201-character text are refused with `bad_request` and the ref `settings:quickReplies`, the stored list does not change |
| quick replies (g): settings_change carries key and count; the reply text is in no log, no console line and no frame but settings and the request | the audit line has `key: quickReplies` and `count`, the marker travels in the request frame and in the `settings` push, and in no log line, no console line and no other frame |
| quick replies (f): a settings file with an empty list shows no chips (own harness, LAST) | no chip row at all, the plain reply box still works |
| snooze (a): 1 h shows the chip on both pages, a tap opens Settings, Cancel removes it on both | no chip before, the chip on both pages (live), a tap opens the settings with Cancel armed, Cancel removes it on both pages |
| snooze (b): a lead finishing during a snooze is dropped (snoozed), nothing is sent; after Cancel the next cycle sends | `push_dropped` with `why: snoozed`, no `push_sent` for 8 s, and after Cancel the next cycle sends (`devices:1 failed:1`, the fake key) |
| snooze (c): quiet hours covering now show the chip, drop the alert (quiet); switching them off restores alerts | the chip reads "Quiet hours now", a finish logs `why: quiet`, the page's own switch turns them off and the next cycle alerts again |
| snooze (d): a test notification still sends during a snooze | `push_sent` with `kind: test` and one device |
| snooze (f): a snooze 8 days ahead is stored as 0; a 17 h quiet window is bad_request with the key ref | the stored `snooze.until` is 0, the window is refused with `bad_request` and the ref `settings:quietHours`, and the refused window is not stored |
| snooze (g): a snooze of 3 s shows the chip and removes it by itself; a finish afterwards alerts | the chip appears and goes by itself on its timer, the next cycle alerts |
| snooze (h): the journal and the frames never contain the endpoint or a key | neither the journal nor the websocket frames hold the endpoint, the secret or the keys (and the journal did have push lines to scan) |
| snooze (e): log out all browsers clears the snooze and keeps the quiet hours (LAST) | after logging in again the chip is gone, `settings.json` holds `snooze.until` 0 and the quiet hours stay |
| usage alert (a): 95 % sends exactly ONE usage push; rewriting the same window for 25 s sends nothing more | one `push_sent` with `kind: usage` and `devices:1 failed:1`, five rewrites of the same window send nothing more |
| usage alert (b): the same window with resetsAt +2 h (still within the 5-hour cap) and still 95 % alerts a second time | the second alert goes out for the new period (a reading further ahead than the window's cap is skipped) |
| usage alert (c): switched off nothing is sent and nothing is marked; switching on delivers once for the window that is high | off: no alert; on: exactly one |
| usage alert (d): a reading whose updatedAt is 7 hours old never alerts | no usage push and no `usage_cap` drop |
| usage alert (e): during a snooze the crossing is dropped (snoozed) and stays silent afterwards | one `push_dropped` with `why: snoozed`, no push, and nothing follows after the snooze ends |
| usage alert (f): the journal and the frames hold no endpoint, key or push payload text | the push payload text stays out of the journal and of the frames |

## Start a team (`tests/e2e/team.test.ts`)

**No network, no model call.** The app runs the **stub script** of `tests/e2e/teamstub.ts` (never the real `herdr-team-setup` scripts): a
temporary directory under the system temp dir with a `herdr-team-full.sh` that answers `roles --json` from a canned catalogue, a
`lib/herdr-team-lib.sh` stub file, an empty `templates/`, a `bin/pi` copy of the e2e stub and a `calls.log` with the argument arrays of
every `up` call. The modes are `ok` (exit 0), `fail` (a unique marker on stderr, exit 1) and `sleep` (`sleep 60` under a unique per-run
marker). The catalogue carries the **real** table's models and persona names, and the persona files are written under the harness's temp
home (`<h.home>/.pi/agent/agents/<persona>.md`, dirs 0700, files 0600).

The stub asserts up front that every directory of the app's `sessionPath` is closed to group and world writers (the trust check would
refuse it with the bare token `path`) and that the harness home lies under the system temp dir. The harness config sets **`teamAgentCap: 0`**
(the cap counts the host's **real** running agents, so it would refuse the test otherwise) and the stub's `bin` directory as the `sessionPath`.
The three groups run one after the other (they share the run id and `stop()` sweeps the run's throwaways).

The **pi-args file** (`<h.home>/pi-args`) is written by the e2e stub of `pi`: it holds the arguments herdr typed after `pi`, so the test can
see that the lead was started as `--name <session>.lead`.

| Test | Checks |
|---|---|
| team (a): no teamSetupDir: no Team choice in the dialog, and the catalogue answer is `roles: null` | without `teamSetupDir` the feature is off: no Team radio, no picker, and the catalogue answers with nothing (a late answer does not add the choice either) |
| team (b): the Team choice, the suggestion, the owner's pick, Reset, the confirm screen; Solo sends no team key | the suggestion follows the answers with a reason per role, the owner's tap wins over a later suggestion, **Reset to suggestion** restores it, the confirm screen names the agents (workers **plus the lead**) and the model tally, **Back** runs nothing, and a Solo request carries no `team` key (the script never runs) |
| team (c): a Small team: one `up` call, the lead's name, the result panel, the audit line | exactly one `up` call with the argument array `up --session <name> --dir <resolved dir> --roles <canonical order>`, the progress steps are server, workspace, agent, team, the lead is started as `<session>.lead` (in `pi-args`), the panel says "Team started: 4 workers." and "Ask the lead to read .herdr-team/lead.md.", and the `team_start` line carries the workers, started, failed, reason and roles - **no path** in it |
| team (d): a failing script: all roles named, the session and its lead stay, the stderr marker appears nowhere | the panel names every role that did not start and says the session and its lead are fine, the session still runs and the lead `pi` is still there, the audit line says `script_failed`, and the script's stderr marker is in neither the server log, nor a frame, nor the page console |
| team (f): pre-flight refusals create no session and run no script | a project with an existing `.herdr-team/state.json` and one that **tracks** `.herdr-team` in git are refused with a clear text, a 42-character name and a directory with a space never send a `session.new` frame - in every case: no session, no unit, no script run |
| team (g): Stop while the script sleeps: the session stops within seconds, the process group is gone, the dialog says it was stopped | the sleeping process group is gone, the session stops within seconds, the panel says "The team start was stopped.", the audit line says `stopped`, and Stop was not answered `busy` |

## Ideas (`tests/e2e/ideas.test.ts`)

**No network.** Every test gets its own throwaway session. The harness app runs with `HOME=<h.home>`, so its ideas dir is
`<h.home>/.local/share/herdr-webui/ideas`; the **command and the skill are installed into that home only** (`deploy/ideas/install.sh` with
`HOME=<h.home>`), and the test asserts that the **real** `~/.local/share/herdr-webui/ideas`, `~/.local/bin/herdr-ideas` and
`~/.pi/agent/skills/herdr-ideas` are exactly as before (they do not exist). The **command's writes go straight into the file** and never
touch the websocket budget; the writes from the page and from raw clients share **one per-login limiter (2/s, 30/min)**, so the UI steps
sleep 1.1 s between two writes - only case (h) bursts on purpose. A hidden page is simulated by overriding `document.visibilityState` and
dispatching a `visibilitychange` (the `push.test.ts` precedent).

| Test | Checks |
|---|---|
| ideas (a): the ideas route highlights the chip and no tab; Add makes a row with `you` and the chip counts it | the route is `#/s/<session>/ideas`, the chip is the current page and no tab is, the new row says `task · you`, the chip reads "Ideas · 1" and the status line is empty |
| ideas (b): a command add appears LIVE with `agent`, the chip count follows | an item added by the command appears in the open page without a reload, marked `feature · agent`, and the chip count follows the next add |
| ideas (c): open -> doing -> done -> open from the UI; a command status with a note shows live | the status chips move the row between the groups, the chip shows the doing count ("Ideas · 1 ▶1"), a done item leaves the main list and is counted under the collapsed Done, it can be opened and set back to open, and a status with a note from the command shows up live |
| ideas (d): edit text and Remove (inline confirm) hide the item; the log keeps the text, the command no longer lists it | the edit replaces the text, **Keep** changes nothing, **Remove** hides the item, the **log still holds both texts** (Remove hides, it does not purge) and the command no longer prints it |
| ideas (e): a reload keeps the list; a second page of the same login sees changes live | the list survives a reload, the second page follows the changes |
| ideas (f): a hidden page unsubscribes and gets nothing; showing it brings the list current; ideas.sub is replayed after a dropped socket | a hidden page sends `ideas.unsub` and gets no push (two watcher polls), showing it subscribes again and catches up, and after a dropped socket the reconnect replays `ideas.sub` and the changes arrive again |
| ideas (g): a hostile file shows the sane items without an escape byte; a 2.5 MiB file shows the too-large state (never an empty list) and compact repairs it | the broken lines are skipped (the page says how many damaged lines), the sane items show, no escape byte reaches the page, an unterminated last line is not applied; **a second throwaway session** carries the 2.5 MiB file: it shows the too-large banner instead of an empty list, the page keeps working, and `herdr-ideas compact` repairs it ("compacted: 1 live, 0 done kept") |
| ideas (h): a session that is not running -> not_found with the ideas ref; a third write inside one second -> limit; ideas.set with two fields -> bad_request | a session that is gone is refused with `not_found` and the `ideas:<session>` ref (nothing is written for it), the third write inside one second is refused with `limit` (exactly two lines were written) and a `set` with two fields is refused with `bad_request` |
| ideas (i): idea_add / idea_set / idea_drop carry fixed fields; no idea text or note in the server log, an error frame or the page console | one audit line of each kind with the fixed fields only, and neither the item text nor the note appears in the server log, in an error frame or in the page console |

## Terminal backgrounds (`tests/e2e/background.test.ts`)

**No network, no model call.** The pictures are built in the test (a PNG with `node:zlib`, a crafted JPEG from `src/server/jpegfixture.ts`). The
app runs with `HOME=<h.home>`, so the picture store is `<h.home>/.local/share/herdr-webui/backgrounds` - the **real** `~/.local/share/herdr-webui`
of the owner is never touched. The upload budget is **per login** (2/s, 6/min), so every test that uploads a picture **logs in for itself**; the
pages that only read share the harness login. Every page is its own browser **context**, so the per-device switch (`localStorage`) is per page.
**Every row that needs a picture sets it up itself** (an upload + a `settings.put` over the websocket), so a single row can be run alone
(`--test-name-pattern "backgrounds \(b\)"`). The "home" row uses a live page whose session list never arrives (so the main area stays on the loading frame) while the settings frame arrives: the app really knows the default and still shows no session. (The root route `#/` itself is Home and has no session scope.)

| Test | Checks |
|---|---|
| backgrounds (a): a picked PNG becomes a stripped JPEG in the store and shows behind the terminals in two browsers | the stored file has **no APPn and no COM** marker, is at most 400 KiB and has the SOF of **1600x800** (the browser shrank the 2400x1200 PNG); the `v` in `--bg-image` is the sha256 of the stored bytes and the file name; the xterm layer is `rgba(0, 0, 0, 0)`; a **second context** shows the same picture; the **History overlay** stays the opaque `--term-bg`; no CSP violation |
| backgrounds (b): a fresh browser opened straight on the session's URL shows the picture | the row sets its **own** picture; the deep link `#/s/<A>/t/<tab>` in a cold context gives `.main[data-bg="image"]` (no click, no warm cache) |
| backgrounds (c): the device switch turns the picture off on this device only, and survives a reload | the row sets its **own** picture (an upload + a `settings.put`); `hw.bgoff` removes `data-bg`, the terminal layer is opaque again, the switch is still off after a reload, and another context (its own localStorage) still shows the picture |
| backgrounds (d): the fill measurement of a grid is the same with and without a background | a 2x2 grid: the terminal box, the scroll flags and the **real pty size** (`/proc`, never the app) are the same with a preset on; the reading waits for two identical measurements in a row (a pane that changes its state moves the cell head by a few pixels) |
| backgrounds (e): a session without its own picture shows the default; "Use default" gives the session's picture back to the default | the row sets its **own** picture for the session and preset 1 as the default; the **other** session shows `data-bgp="1"`; "Use default" on the session with its own picture leaves the default preset and **no stale picture URL** on `.main` |
| backgrounds (f): the three dimming levels give three different veils, in growing order | the percent is parsed from the computed `color-mix(...)` string: `subtle` < `medium` < `strong` (the stored dimming; the chips read Strong / Medium / Faint), each between 0 and 100 % (the settings budget is 2 writes per second: the clicks are spaced, and a refused save would revert the choice) |
| backgrounds (g): the home screen has no session scope and asks for no picture, even with a picture as the default | the default **is** a picture and the app knows it (the "My picture" chip is the current choice of the default scope), yet the route without a session shows no "This session" chip and sends **no** `/api/bg` request |
| backgrounds (h): a file the browser cannot read shows the fixed text and saves nothing | a HEIC-like file gives *"cannot read that picture"* in the status line and **no** `settings.put` is sent |
| backgrounds (i): with the socket down the picture is uploaded but the choice is not saved | the websocket never connects: the status line says **"Not connected."**, the **store holds one file more** (the upload is an HTTP request) and **no setting references it** (the server's own value is read back over a websocket) |
| backgrounds (j): the server strips the metadata of a picture uploaded outside the browser and serves it only to a login | the crafted GPS JPEG is stored without "GPSLATITUDE"; the journal line is `background_upload { size, v }`; **without a cookie** the upload and the read are **401**; with a cookie the picture comes with `image/jpeg`, `nosniff`, `private, max-age=31536000, immutable` and **no** `accept-ranges`; `?v=../x` is **404** |
| backgrounds (k): two devices that change different scopes at the same time converge | one page changes the session scope, the other the default (at the same time): both end up with the **same** background (the server is the authority) and no stale picture URL |
| backgrounds (l): a placeholder cell keeps its own background while the picture shows around it | a 5-pane tab shows 4 live cells and one placeholder; the placeholder's background **is** `--surface` (the same colour, not transparent) |

## Work timeline and badge (`tests/e2e/timeline.test.ts`, `tests/e2e/badge.test.ts`)

**No model call.** Both files run the harness app with `HOME=<h.home>` (a temp dir): the timeline reads **planted** pi files under `<h.home>/.pi/agent/sessions/<dir>/*.jsonl` (invented names, times and costs; the real `~/.pi` is never read), the activity log is `<h.home>/.local/share/herdr-webui/activity/events.jsonl` (the real one is never touched). The alert marker and the log hygiene case need a notifier, so the harness app runs with `config: { pushSubject }`, `alertDelay: "0"` and `alertIgnoreSessions: []` (the live default `["webui-test-"]` would silence the throwaway sessions). The feed screen is gone, so `tests/e2e/activity.test.ts` was replaced by these two files: the cases that never needed the view (cursors, the icon badge, the logout wipe, no push = no crash, the log file) live on in `badge.test.ts`; the rows, divider, unread count and clear button no longer exist.

| Test | Checks |
|---|---|
| timeline (a): an empty root | the empty notice, the sidebar row reads exactly "Timeline" with no count, `drawer-dot` and `activity-open` are gone, the old `#/activity` opens the timeline |
| timeline (b): the planted lanes | lanes `lead`, `backend`, `pi`, three bars, one handoff line, the aborted bar is drawn cancelled, a tapped bar opens the card with time and cost |
| timeline (b2): the keyboard | a bar is focusable (SVG needs lowercase `tabindex`) and Enter opens its card |
| timeline (c): the range chips | the chips switch; only 7 days shows the three-day-old lane; back on Today the old lane is gone again |
| timeline (d): hostile planting | an invalid name with `<script>`, a symlink and a 2 MB line create no lane, no injected text, and no "incomplete" for one skipped line |
| timeline (e): the raw ws surface | 5 asks in a second give exactly one `limit` error with `ref: "timeline.get"`; a malformed range gives `bad_request` with the same ref; the answer holds only whitelisted keys and no path |
| timeline (f): a 390 px phone | the group select is there and the page does not overflow sideways |
| timeline (g): an alert marker | a blocked lead of a throwaway session puts a `blocked` mark on its `<session>.lead` lane, and the marker is drawn |
| badge (a): the cursors | a context that connects after the events starts at the newest; an early one keeps its own cursor |
| badge (b): the icon badge | with a stubbed Badging API the page only ever clears the icon (0), also after a new event |
| badge (f): the cursors and the logout | `badgeSeq` and `feedSeq` sit in IndexedDB `hw-activity`; the logout wipes both |
| badge (i): the log file | the file is 0600 in a 0700 dir, every line is at most 512 bytes with only the fixed keys, and no terminal text, token or path is in it (the secret-looking text is really printed on the pane first) |
| badge (h): without push | a second harness without `pushSubject`: no crash, the push row says "unavailable", no count |

**Not checked here** (the owner's manual list): the real iPhone badge (it appears on a push, is cleared when the app is opened and counts the held-back events with the next push), the **Badges** permission in iOS Settings, quiet hours over a whole night, and Android/desktop (which have no or only a partial Badging API). The page with a real month of pi files and a real team is also a manual look.

## Spend limits (`tests/e2e/budgets.test.ts`)

**No model call.** The harness app runs with `HOME=<h.home>` (a temp dir), so the monthly scanner reads **planted** pi files under `<h.home>/.pi/agent/sessions/<dir>/*.jsonl` (invented names and costs: a header line, a `herdr-session` marker line carrying the case's own session name, one reply with a cost) and the state file is the app's own `<h.home>/.cache/herdr-webui/budget-state.json`. Each case uses its own marker name (`<throwaway>-<letter>`) because the service keeps a per-name state and a 15-minute retry backoff. The scanner caches for 5 s, so a case waits 6.5 s after planting, asks `budget.get` raw and reloads the page (the block asks again when it mounts; the client poll is 30 s). The fake push device of `usagealert.test.ts` makes the sender fail in the encryption step, before any request: the alert is counted as a `push_sent {kind:"budget"}` line (a `budget_alert` line is written only after a real hand-over, so it cannot appear offline).

| Test | Checks |
|---|---|
| budgets (a): 80 % | limit 10 typed into the row, spend 8.50: the row says `80 % used`, the alert fires exactly once |
| budgets (b): paused | spend 12 against 10: `PAUSED`, the state file lists the name, mode `0600` in a `0700` dir |
| budgets (c): continue | `Continue without limit this month` removes the name from the state file and stores `until` = this month; the row says `limit off until the 1st of next month` |
| budgets (d): clear | an empty input says `no limit` and the entry leaves the setting |
| budgets (e): lowered | a limit lowered below the spend pauses again |
| budgets (f): quiet hours | quiet hours on: the pause is written and no alert is sent; off: the alert is sent exactly once |
| budgets (g): a 390 px phone | the Quota tab, the block and every row do not overflow sideways |
| budgets (h): no leak | the page shows no path, no planted folder or file name and no planted prompt text |
| budgets (i): a limit alert tap | a cold tap on a limit alert lands on that session's row, and a meter tap lands on its card |
| budgets (j): [lc115] raise limit and resume | a paused row's **Raise limit and resume** (`budget-raise`) opens the form under the row (`budget-form`) prefilled with the current limit 10 and the note "Spent this month: $12.00. Enter more than $12.00."; saving 20 writes the setting (limit 20, no `until`), lifts the pause, the row says `ok` and the status line says "Resumed. Waiting turns go on within 30 seconds." |
| budgets (k): [lc115] re-enable limit | a continued row (after reload it says `limit off until the 1st of next month`) offers **Re-enable limit** (`budget-enable`) while spent 12 and limit 10; the form warns "Already spent: $12.00 of $10. The session pauses at each agent's next turn." and "Enter more than $12.00 to keep it running.", its save button reads **Re-enable and pause**; saving drops `until`, keeps limit 10, lists the name in the state file again and the row says `PAUSED` with the status line "Limit is on again. The session is paused." |

**Not checked here** (the owner's manual list): the real push on a phone at 80 % and 100 %, a real pi that waits (install with `deploy/quota-guard/install.sh`, restart the pis), and whether pi's sub-agent children carry the marker.

## Blocked inbox entry (`tests/e2e/blockedterminal.test.ts`) [lc115]

**No model call.** The fixture is `askTeam` from `tests/e2e/roomaskfixture.ts` (a throwaway herdr session, a lead and a lane pi pane running a symlink to `cat`, planted session files and queue log) plus a second pane split with `herdr pane split` so the tab is not a one-pane tab: on a desktop a one-pane tab sends a `term.control` frame by itself for the pane size (review P2-5), which would hide whether the page asked for control. The harness app runs with `HOME=<h.home>` (a temp dir). The test opens `#/s/<session>/room/decisions`, takes the blocked entry's new plain link and checks read-only behaviour; it never types into a real terminal or changes a real pane.

| Test | Checks |
|---|---|
| blockedterminal | the blocked inbox entry's **Open live terminal** (`decision-terminal-0`) is an `<a>` with the pane route `#/s/<session>/t/<tab>/p/<pane>`; clicking it opens that pane in observe mode (`waitMode("observe")`); **Take control** (`take-control`) carries `primary` while **Reply** (`pane-reply`) does not; no plain `term.control` (a size ask with `fill` is allowed), `term.takeover` or `term.input` frame is sent; typed keys do not change the pane screen. The room header link stays on `#/s/<session>/room/decisions` (no `?scope=all`) because no other session has a blocked agent |

## Decision inbox: this session and all sessions (`tests/e2e/decisioninbox.test.ts`, `tests/e2e/inboxall.test.ts`, `tests/e2e/inboxphone.test.ts`) [lc116]

**No model call.** All three files use the room fixture (`askTeam` from `tests/e2e/roomaskfixture.ts`): a throwaway herdr session with an idle lead and a backend lane running a symlink `pi` to `cat`, planted pi session files and a queue log under the harness temp `HOME` (real queue events written with `plantQueue` / `askLine`). The real home is never touched. A team's state is planted with `writeState` (lead pane and terminal); the app reads the work views through the server's normal `work.decisions` path.

| Test | Checks |
|---|---|
| `decisioninbox.test.ts` | the header link counts this session's two questions plus a blocked agent and stays on `#/s/<session>/room/decisions` when no other session has a blocked agent; the switch starts on **This session**; the intro says "Open questions, results to review and blocked agents of ..."; two open questions show the per-question note, the oldest first, and a blocked agent is listed without options; tapping an option sends `Answer to p5-db (<id>): Use SQLite` to the lead once and closes only that question |
| `inboxall.test.ts` | two teams A and B, a question in each and a blocked agent in B (two-pane tab, review P2-5); from A's room the header link reads "Decision inbox (2)" and opens `#/s/<A>/room/decisions?scope=all`; **All sessions** is on, coverage says "All N sessions were read." for the sessions herdr lists, groups show A first then B; answering B's option sends `Answer to pB (<id>): Two` to B's lead exactly once and nothing to A's lead, removes B's question while A's question and B's blocked agent stay; B's `decision-terminal` plain link goes to B's pane route and opens read-only (observe mode, Take control bright, no plain `term.control` (a size ask with `fill` is allowed), no `term.takeover`/`term.input` frames, typed keys reach nothing) |
| `inboxphone.test.ts` | a 360x800 touch phone in light and dark (`emulateMedia`): the `?scope=all` inbox with a question and a blocked agent has no sideways scrolling and no sideways-scrolling control; every visible button/link/input/select/summary is at least 44 px; the scope switch halves are 44 px buttons; the dark scheme changes the palette; no console, CSP or server error frames |

## Draft to assignment (`tests/e2e/draftassign.test.ts`) [lc115]

**No model call.** `askTeam` plants idle pi panes and session files so the room has its lead pane and a message feed. The test writes into the harness's temp `HOME` only: a team record at `<h.home>/.local/share/herdr-webui/teams/<session>/record.json` (lead Milo plus a backend member) and an executable `herdr-queue` stub at `<h.home>/.local/bin/herdr-queue` (the server refuses an assignment write without the CLI), and creates `.herdr-team/{briefs,reports}` mode `0700` in the throwaway project folder. The real home is never read or written. The page opens the lead's drawer in `#/s/<session>/room`.

| Test | Checks |
|---|---|
| draftassign | the lead's drawer has the prompt field `room-hero-reply` labelled "Prompt for Milo"; typing a multi-line draft enables **Make this an assignment** (`draft-assign`); its form (`assign-dialog`) holds the draft as `assign-text`; **Cancel** closes the form, reopens the drawer with the draft byte for byte and the focus back in the composer; recording the assignment closes on a receipt containing "Recorded for Milo", clears the draft on reopening, and no `pane.prompt` was sent on the button click, on Cancel or on submit. The read cooldown `limit` errors for `feed`, `thread` and `lastmessage` are allowed; any other error frame fails the test |

## The OpenAI meter (`tests/e2e/usageopenai.test.ts`, `tests/e2e/usageopenai.states.test.ts`, `tests/e2e/usageopenai.room.test.ts`)

**No network, no model call.** The readings are faked on the wire: a page route rewrites the server's `usage` frames on their way to the page (the mechanism of `tests/e2e/usagemeters.test.ts`), so the OpenAI reading is made up (40 % of the 5-hour window, 12 % of the week, plan "plus") and no real usage file is read or written. The helper `tests/e2e/openaiusage.ts` holds the frame rewrite, the readings and the guard rule (a `term.open` for a session that is not this run's throwaway is dropped, because a page route replaces the harness's context route). The old `tests/e2e/usagemeters.test.ts` is not touched and stays green.

| File | Cases |
|---|---|
| `usageopenai.test.ts` | the bar with the meters: the four chips (the crit meter first, the OpenAI one last), no `+N` chip, and the OpenAI and Radius marks as an inline svg with one path; the Usage & budget page: the OpenAI card with the 5-hour and the week row, its ticks and its mark; the regression: a frame **without** the OpenAI keys shows no chip and no card; the phone (390x844): no horizontal scroll, no CSP violation and no request to a host other than the app's |
| `usageopenai.states.test.ts` | the four states: a rejected login (a crit chip that says "openai login rejected"), an expired login (a dim chip and the note how to renew it), a reached limit (a crit chip at 100 %) and a stale reading (a dim chip) |
| `usageopenai.room.test.ts` | the Team Room strip: the OpenAI row carries the OpenAI mark. The room is only "ready" with an agent pane, so the file copies the agent fixture of `tests/e2e/roomstrips.test.ts` (a fake `pi` in the foreground, a planted pi session file, herdr's own agent report) |

Each file has its own harness (one throwaway herdr session, one chromium) and is run alone; a whole file is green in about 5 to 10 seconds.

## Attach a picture (`tests/e2e/attach.test.ts`)

**No network, no model call.** The fixture is the one of `tests/e2e/reply.test.ts` (copied, that file is not edited): a pane running a process
literally named `pi` (a symlink `pi` -> `cat` in a temp dir, started as `<dir>/pi -v`), marked with
`herdr pane report-agent <pane> --source e2e-attach --agent pi --state idle`. The status flips push nothing: the harness app has **no
`pushSubject`** (no notifier at all) and the **live** service ignores the `webui-test-*` sessions.

**Run it from a build copy** (the `dist/web` of the main checkout is what a live service serves, so it is never built there). A build copy is a copy of the
checkout under your home: extract the committed tree (`git archive HEAD | tar -x -C "$D"`), symlink the checkout's `node_modules` into it, run
`npm run build` in the copy, run the test there, delete the copy:
```
D="$HOME/.cache/hw-run-attach"; rm -rf "$D"; mkdir -p "$D" && git archive HEAD | tar -x -C "$D" && ln -s "$PWD/node_modules" "$D/node_modules" \
  && (cd "$D" && npm run build && timeout 300 node --test --test-concurrency=1 --test-timeout=240000 tests/e2e/attach.test.ts); rm -rf "$D"
```

The uploads live in the **harness HOME** (`<h.home>/.local/share/herdr-webui/uploads`), never in the real home. The upload limiter is per **login**
(2/s, 6/min), so every row that uploads runs in its **own context** (its own login) and uploads at most 3 times there; the store itself is shared
by the whole file, so the rows count the **delta** (the files that are new).

| Test | Checks |
|---|---|
| attach (a): a picked PNG is appended to the draft, the caret stays and Send delivers it | the draft starts with the typed text and ends with ` picture: <path>`; **the caret is still at 3** (a controlled textarea without the restore jumps to the end); the stored file is `<16 hex>.png`, mode 0600, and its chunk walk is `IHDR, IDAT, IEND` only; **the same picture again** appends the same path a second time and the store still holds one file; Send delivers it and the pane shows the 16 hex name (the path wraps, so the hex is looked for without the whitespace) |
| attach (b): a JPEG made in the page is stored as a .jpg without an APPn marker | the stored file is `<16 hex>.jpg`, its SOF side is <= 2000 and the segment walk holds no APPn |
| attach (c): the raw endpoint strips the metadata of a JPEG and of a PNG | `page.request.post` with a valid `Origin`: a JPEG with an APP1 (GPS) **and a second complete JPEG after the EOI** -> 200, stored without APP1/Exif and with exactly one EOI; a PNG with a `tEXt`, an `eXIf` and 100 bytes after the IEND -> 200, stored with only IHDR/IDAT/IEND |
| attach (d): a too big and an unreadable file are refused in the browser | a 30 MB `image/png` and an `image/heic` "not an image" give the fixed texts, **no** `POST /api/upload` is sent and the store does not change |
| attach (e): an anonymous upload is 401; the wrong verbs are 405/404 | an anonymous POST (a context without the cookie) is 401; `GET /api/upload` is 405, `GET /api/uploads/x` is 404 (that an anonymous probe burns no budget is proved by the **unit** parity matrix: the e2e row runs in a fresh login with its own budget and cannot prove it) |
| attach (f): an upload that finishes after the dialog was closed still lands in the pane's draft | the `/api/upload` answer is delayed 1.5 s, `Esc` closes the dialog, and reopening it shows `picture: <path>` for the pane the upload was started for |
| attach (g): while the upload is out the picker is disabled and Send stays enabled | the file input is disabled while the status says "Uploading", and Send is still enabled (with a non-empty draft) |
| attach (h): the limits note beside "Attach picture" | the note is visible in the open dialog **before any pick**, names the limits ("25 MB", "2000 px") and the file input's `aria-describedby` points at it; it is still visible **while an upload is out** and **after an error** (a refused 30 MB file); on a **390 px phone** the note is fully inside the dialog (its right edge is inside the dialog's, nothing scrolls sideways) |

**Not checked here** (the owner's manual list): an upload over a **weak connection** (the 30 s `requestTimeout` needs about 100 KB/s for 3 MiB), the
**iPhone picker** (the Photos library and Files) and a **HEIC** photo, a **big photo**, the agent (pi, and Claude Code) really **reading**
`picture: <path>`, and how pi shows a 2000 px PNG.

## Container sessions (`tests/integration/container.test.ts`, `tests/e2e/container.test.ts`, `deploy/containers/*.test.ts`)

Three layers, with different needs:

| Layer | Needs podman? | Where it runs |
|---|---|---|
| **Unit rows** (`src/server/container*.test.ts`, `deploy/containers/*.test.ts`) | **No.** A fake podman (`src/server/fakepodman.mjs`: a state file and an argv log) and injected file-system seams over temp `/proc` and cgroup trees stand in; nothing in `npm test` ever starts a container | `npm test` (over 9,000 tests: give the gate a generous timeout) |
| **Real-podman integration** (`tests/integration/container.test.ts`) | **Yes**, a built image | on demand, from a build copy; **outside** the `npm test` and e2e globs on purpose |
| **Browser e2e** (`tests/e2e/container.test.ts`, `tests/e2e/container-team.test.ts`) | **Yes**, a built image, plus chromium | **part of the default `npm run e2e` gate** (the glob is `tests/e2e/*.test.ts`): it **skips with one clear line** without podman, the image, cgroup delegation of `cpu memory pids` or a writable `/dev/shm`, and otherwise adds **fifteen rows** with 240-600 s timeouts (several minutes) to the run: the ten solo rows in `container.test.ts` and the five container-TEAM rows in `container-team.test.ts` |

The e2e files `tests/e2e/container.test.ts` (the ten solo rows, `maxSessions: 1`) and `tests/e2e/container-team.test.ts` (container TEAMS: its own harness with `maxSessions: 2`, `maxTeamSessions: 1`, so the TEAM cap is what binds in row 3; the ten solo rows are untouched on purpose) and the integration file `tests/integration/container.test.ts` exist (rows below).

**What the unit rows in `deploy/containers/` cover:** `entry.test.ts` runs `entry.sh` with recorder stubs for `socat` and `herdr` (the name rule, the forwarder
argv, the readiness window, the supervisor restart) **inside a private network namespace** (`unshare -Urn`, loopback up), so it never collides with a listener on
the host's `127.0.0.1:3128` or with another run of the same file; where unprivileged user namespaces or `ip` are missing it falls back to the host namespace and
**skips** the rows that need port 3128 when it is busy. It also pins the `Containerfile` and `build.sh` source rules and runs `bridge.sh` against a stub `npm`
(argv, working directory, the empty npm config files, the locked and unlocked modes, refusals). `install-keys.test.ts` runs the key helper and the agent-unit installer
with `HOME`, every directory and `PATH` inside a temp dir and a stub `systemctl` (the real one and `~/.ssh` are unreachable). Real-podman checks of the image itself:
`deploy/containers/build.sh --tag localhost/hspike-agent && deploy/containers/smoke.sh localhost/hspike-agent` (throwaway container `hspike-smoke-*`; remove the image afterwards).

### The skip conditions (integration and e2e)

Each file **skips with one clear line** (never fails) when any of these is missing, probed in `before`/at the start of each row:

- `podman` is not installed or `podman info` fails (override the binary with `TEST_PODMAN_BIN`);
- the image `localhost/herdr-webui-agent` does not exist (`podman image exists`; override with `TEST_CONTAINER_IMAGE`): build it first with `deploy/containers/build.sh`;
- rootless podman or the cgroup v2 delegation of `cpu memory pids` to the user manager (`user@<uid>.service/cgroup.controllers`) is absent (the e2e needs the real pre-flight to pass);
- `/dev/shm` is not writable (the e2e's short harness layout; the integration file falls back to the OS temp dir);
- **the team rows** (integration rows 1-6 of "Team rows" below, and `container-team.test.ts`) also need an image whose label `herdr-webui.image-rev` is **>= 2** (an older image has no `jq` and no `team-run.sh`: rebuild with `deploy/containers/build.sh`), and the integration team rows need the real package tree (below).

A skip is **not** a pass: at the release gate the container e2e and the integration file must actually run (no skip line, N tests executed). **`HW_REQUIRE_CONTAINER=1`** turns a missing precondition into a FAILURE instead of a skip in the integration file (every row) and in `container-team.test.ts` (every row); set it in the gate command. (The old `container.test.ts` still skips quietly: check `# skipped 0` in its summary.)

### Running them from a build copy

The `dist/web` of the main checkout is what the live service serves, so never build there for a test. Make a throwaway copy of the committed tree, build **in the copy**, run, delete.
Two environment rules come from the per-session proxy unit (it runs with `PrivateTmp=yes` and loads the proxy script from the checkout):

- the **copy must lie under `$HOME`, not under `/tmp`** (a script under `/tmp` is invisible to the unit: `Cannot find module`), and
- the **e2e harness directory must not be under `/tmp`** and must be SHORT: the container e2e starts the harness with `shortBase: true` (HOME = `/dev/shm/hXXXXXX`: the unit's `ReadWritePaths` dir would not exist in its private `/tmp`, status 226/NAMESPACE, and the reach sockets live under `<HOME>/.local/share/herdr-webui/r/<8hex>/herdr/sessions/<name>/herdr-client.sock`, which must stay under the 108-character `sun_path` limit: HOME 16 + 25 + 11 + 16 + name + 18 <= 107, so the session names are `webui-test-<8hex>-<one letter>`, 21 characters, never longer than 24: the `name` refusal of a real dataDir is `len(dataDir) + 45 + len(name) <= 107`), and the app runs as the harness's unit (`unit: true`: NoNewPrivileges, the production shape, `restartApp()` for the restart/adopt row).

```bash
D="$HOME/.cache/hw-run-copy"; rm -rf "$D"; mkdir -p "$D"
git archive HEAD | tar -x -C "$D"          # the committed tree; copy your uncommitted test files over it if needed
ln -s "$PWD/node_modules" "$D/node_modules"
(cd "$D" && npm run build)
# the image must exist once (built from the checkout): deploy/containers/build.sh   (TEST_CONTAINER_IMAGE selects another tag)
export HW_REQUIRE_CONTAINER=1                                                           # a skip at the gate FAILS
export TEST_BRIDGE_TREE="$HOME/.cache/hw-run-container/data/container-assets/bridge"   # the dir that CONTAINS node_modules (bridge.sh output); mounted read-only, never written
(cd "$D" && timeout 1700 node --test --test-concurrency=1 --test-timeout=600000 tests/integration/container.test.ts tests/e2e/container.test.ts tests/e2e/container-team.test.ts)
rm -rf "$D"
```

`TEST_BRIDGE_TREE` (integration team rows only) = a prebuilt `<dir>` holding `node_modules/{pi-claude-bridge,pi-intercom,pi-ollama-cloud,tsx,@esbuild/linux-x64}` as built by `deploy/containers/bridge.sh --data-dir <x>` (the tree is `<x>/container-assets/bridge`). Unset: the file builds it once into a temp dir with `bridge.sh` (needs the network) and the rows skip with one line when that fails. Keep the tree OUTSIDE `$D` (the recipe deletes `$D`; the example tree lives in `hw-run-container/data`, the copy in `hw-run-copy`). **Preconditions to rebuild before a gate**: `deploy/containers/build.sh` (image, label rev 2, `jq`, `team-run.sh`; `smoke.sh` checks them) and `bridge.sh` (the tree: LOCKED, bridge 0.13.3, intercom 0.19.0, ollama 0.13.1).

The e2e harness configuration: `containers: { enabled: true, podmanHome: <the real home>, roots: [<a temp dir>], maxSessions: 1, limits: 512m/1 cpu/512 pids, allow: [example.com:443], credentials: { piAgentFrom: <a temp copy of the pi extensions and launcher with a FAKE auth.json>, claudeTokenFile: <a temp file holding fake-claude-token-0000>, keyDir/bridgeDir/signingAgentDir: temp fixtures } }` (the pi install and the pi-managed node are mounted read-only from the real home: they are code), a throwaway git repository as the project, sessions named by the harness (`webui-test-*`). **Every credentials path of a test is a temp fixture with FAKE values**; the file refuses a credentials path under the real home. The credential fixtures and the roots live in SEPARATE temp dirs (the forbidden table refuses a project below the grandparent of the bridge dir or the token file's parent). Nothing writes the owner's `~/.local/share/herdr-webui` or `~/.config/herdr-webui` (the harness app has its own HOME). The `after` hook stops the container sessions through the product path and sweeps leftovers (containers `herdr-webui-webui-test-*`, units, temp dirs).

### What the integration file checks today

- **The real `podman inspect` shape** (the runtime's exact narrow `--format`): the 64-hex id (`{{json .ID}}`; `{{json .Id}}` does **not** evaluate), the numeric init pid, the labels object **including podman's extra `io.buildah.version` label**, and the capitalised mounts array (`Source`, `Destination`). The container is a throwaway `hspike-*` one and is always removed.
- Also real-kernel rows: `resolveInit` accepts the real inspect shape (the scope ends in `libpod-<id>.scope`) and refuses a wrong instance, session, mount source or id; `containerOwns` is true for the socket the container binds and false for another path or the HOST path; `containerPaneSize` equals the container's own `stty size`; a container-planted absolute symlink named `herdr.sock` is refused by the pin while a naive path connect reaches the decoy host socket (the G1 proof); the real systemd `is-active` strings and exit codes (`active`/0, `inactive`/4 for a collected or never-existing unit, `failed`/3); the net unit started through `createNetUnits` binds `p.sock` 0600 in a 0700 dir under `$HOME`, answers a CONNECT with a real reason (`host`, `addr`, never `resolve`/`own`: the `AF_NETLINK` sandbox bug), restarts after `kill -9` and follows the container unit down; the net unit started BEFORE its container unit fails (BindsTo) and leaves no unit. The plan's remaining rows: `containerPaneSize` equals the container's own `stty size`; `containerOwns` true for a socket the container binds and false for another path; `resolveInit` rejects a wrong instance label; a planted absolute symlink named `herdr.sock` is refused by the pin and a decoy host socket gets **zero** connections.

### The e2e rows (`tests/e2e/container.test.ts`; they run in order and share one container session)

The file starts one harness in the production shape (`unit: true`: the app runs as a transient user unit with `NoNewPrivileges`, so `restartApp()` is a real restart; `shortBase: true`: the harness HOME is `/dev/shm/hXXXXXX`).

1. **Forbidden directories and roots** (first, before any container session exists: the cap answers before the directory rules): a directory outside `roots`, a symlink escaping `roots` (refused as a bare `bad_request` by the lifecycle's own path check), `$HOME`, a directory containing the checkout: the fixed `root` text, no unit, no container.
2. **Create from the dialog:** tick "Run in a container", name + the temp project: progress reaches done, the session row carries the container tag, `podman ps` shows exactly one container `herdr-webui-<name>-<hex>` with both labels (read with `{{index .Labels "..."}}`) and its unit active, the mode file holds the entry.
3. **Works like a session:** the pane streams; Take control + typing (`echo E2E-$((6*7))` gives `E2E-42`, run through pi's `!` escape); the pty size read inside the container equals the size the page applied (a single read, no retry, taken after the page's fill resizes have all been applied and been quiet for 1.5 s: the server logs one `fit_resize` per resize; a control spawn uses the applied size, then the pty read, then the estimate); the audit line of the first Take control says `size_source:"pty"`; Reply reaches the agent. On a mismatch the row prints the resizes sent and the control starts of the audit log. This row was flaky before a fix in `streams.ts` (the page's fill lease and the explicit Take control raced: a second control spawned at the stale pty size); run it five times in a row after touching `streams.ts`.
4. **Isolation seen from inside the pane:** `ls /home` shows only `agent`; no `~/.ssh`; the project is writable but `.git/hooks` and `.git/config` are read-only; the usage cache is read-only; no uploads directory; `id -u` is the host uid; the root file system is read-only; no token in the audit log or in the web UI process's environment.
5. **Network:** a non-allowlisted host fails from inside (curl prints `000`, the row accepts `000fail`/`fail`) and the proxy's journal has the refusal line; the allowlisted placeholder answers through the fake upstream; the web UI's address and the host's other addresses are unreachable; raw TCP and DNS fail.
6. **The planted symlink (the reach proof):** from the pane replace `herdr.sock` with an absolute symlink to a decoy host socket: the web UI never connects to the decoy.
7. **The web UI restarts:** `restartApp()`; the container and its **net unit keep running** (same unit name, same `MainPID`, checked before and after), the session is re-adopted and listed `running` with the tag, a **second Start answers `exists`**, the pane streams again.
8. **Stop, Start, refusals:** Stop removes the container; Start creates a **new** container on the same session dir (the state survives); with the container stopped and the mode file **corrupt at app start**, Start fails and nothing starts, not even a host server (host processes are told apart from the container's by their one-field `NSpid`); with the file restored Start works again.
9. **Cap and limits:** with `maxSessions: 1` a second container session answers `cap`; `podman inspect` shows the configured memory, CPUs, pids and the read-only root file system.
10. **Delete:** the session dir, the mode entry (last), the agent home, the env file, the proxy dir and units are gone; `podman ps -a` and `systemctl --user list-units 'herdr-webui-*'` are clean (asserted in `after`).

### Team rows (integration, `tests/integration/container.test.ts`, "REAL team container row N")

A real **team container** started like the product: the real `ensureAgentHome({team: true})`, `containerMounts` (row 13 `/opt/hw/team` ro), `podmanRunArgv` with the real `entry.sh`, over the real image, herdr, pi install and package tree; the team scripts are a REAL `scripts/deploy-team-setup.sh` run (the script + `team-setup/` are copied into a throwaway git repo first: a build copy has no `.git`). Fake credentials, `--network none`, names `hspike-t*`; everything is removed in `after`.

1. **env:** `podman exec ... env` KEY set = `ENV_CONSTANTS` + the env file + the image `ENV` + podman's own `container`, nothing else (names only, never values); proxy variables, `SSH_AUTH_SOCK` and the token key are inherited, no `HERDR_*`.
2. **models + broker:** with the team agent home `pi --list-models` lists `claude-bridge` and `ollama-cloud`; `settings.json` = bridge, ollama, intercom (last); the lead pi is started like the lifecycle does and `pi-intercom list --json` (`cli.mjs` of the mounted tree, output `{ok, sessions:[{name,...}]}`) shows it.
3. **a:** the REAL exec argv (`podmanExecArgv`) through `runExec` and `team-run.sh` with the REAL deployed script builds the 4-role team (`explorer,backend,tests,reviewer`): exit 0, lead + 4 agents in `herdr pane list`, lead + 4 on the intercom broker, `.herdr-team/state.json` owned by the host uid. **b:** with a stub `up` that sleeps 5 s the exec client returns only after >= 5 s (and < 15 s).
4. **timeout:** a stub `up` sleeping 60 s (a non-exec'd child) with `deadline-s 2`: the exec ends with **124** (`timedOut`) within 6 s and `podman top` shows no `sleep` / `timeout` / script left.
5. **stale installs** through the REAL `createTeamCapability` + real podman: the good install passes; an image without the label (`podman tag docker.io/library/debian:13-slim localhost/hspike-nolabel`, removed afterwards) -> `image`; a tree without `pi-intercom` -> `image`; a deploy dir with an extra file -> `root`; the audit words `image`, `tree`, `teamdir` appear once each; the host's OCI runtime passes `ociRuntimeOk`.
6. **dev:ino:** after a real `deploy-team-setup.sh` rename swap into the mounted dir the in-container `stat /opt/hw/team` still equals the begin-time record (the mount pins the OLD inode; the dir is empty), while the HOST path's dev:ino differs from it: `execTeam` must compare **both** with `sameInode` (the reviewer's finding).

### The team e2e rows (`tests/e2e/container-team.test.ts`; they run in order, rows 1-4 share team containers)

Its own harness (`startHarness({unit: true, shortBase: true, config})`, SHORT names `webui-test-<id>-t|v|u`), config `containers.maxSessions: 2`, `maxTeamSessions: 1`, `teamLimits` 512m / 1 CPU / 512 pids, `teamSetupDir` = a `makeTeamStub({shape: "deployed"})` dir (ONLY `herdr-team-full.sh`, `herdr-team-small.sh`, `lib/herdr-team-lib.sh`, `templates/`, `specialists.json`, `personas/`, `DEPLOYED_FROM`; the catalogue is embedded; `up` appends its argv to `<project>/.hw-team-calls.log` and sleeps when `<project>/.hw-stub-mode` says `sleep`; the stub `pi` is in a separate trusted bin dir = `sessionPath`), `teamAgentCap: 0`, and a package-tree fixture of three minimal no-op packages (`pi-intercom`, `pi-ollama-cloud`, `tsx`; a bare `{}` package makes pi print "Failed to load extension" and the lead never becomes ready). Persona files are written to the app's HOME (`installPersonas(home, {shm: true})`) and to `<piAgentFrom>/agents/`. It skips with one line without podman, the image **with its label >= 2**, systemd, cgroup delegation or `/dev/shm`.

1. **The dialog:** Team (small, 4 workers) + the container box: the confirm text contains "in one container" and "share one Claude token"; Start: progress `server, workspace, agent, team, done`, `done.team {started: 4, failed: []}`, the sidebar container tag.
2. **What was started:** exactly one `up` line `["up","--session",<name>,"--dir",<realpath>,"--roles","explorer,backend,tests,reviewer"]` in the project; `podman inspect`: memory 512m with `MemorySwap` equal, 1 CPU, 512 pids, read-only root, `/opt/hw/team` read-only, the image label; inside: `settings.json` lists the three packages (intercom last), persona files, `bin/herdr-team` -> `/opt/hw/team/herdr-team-full.sh`; the mode entry has `team: 5`; the audit `team_start` has `container: 1`, `started: 4`, no path.
3. **Team cap:** with `maxSessions: 2` a second team start while one exists answers exactly `code: limit, why: cap, container: true` (the `maxTeamSessions` check, not the session cap); no container, no unit, no `team_start`.
4. **Stop while the stub sleeps:** the first session is stopped and deleted, a second run with `.hw-stub-mode` = `sleep`: at the team step Stop removes the container within 25 s, the dialog says "The team start was stopped.", `podman ps -a` clean, audit reason `stopped`.
5. **Delete:** dirs, mode entry, agent home, env file, units gone, and `<dataDir>/container-net` holds no entries (the proxy dir is hex-keyed, so the test checks the parent, dot names aside).

### Live check (`tests/e2e/live-container-team.live.ts`, by hand; NOT in the e2e glob)

A manual tool for the final gate of container teams, not a regression test: a throwaway app instance (unit mode, short base: the `startHarness` shape, never the live service) with the REAL `scripts/deploy-team-setup.sh` copy as `teamSetupDir`, the built image, the `bridge.sh` tree (`TEST_BRIDGE_TREE`) and fake keys, real idle pi workers, `--network none`. It needs the real image (label >= 2), the tree and the host's persona files. Run it from a throwaway copy:

```bash
TEST_BRIDGE_TREE=<dir containing node_modules> timeout 2700 node --test --test-concurrency=1 --test-timeout=1200000 tests/e2e/live-container-team.live.ts
```

Every measurement prints as a `LIVE:` line. **S1** a 4-role team: `done.team {started 4}`, `pi-intercom list` inside shows lead + 4, the pane list, `podman stats` RAM/pids, Take control on a worker pane (time, `size_source`), typing, Stop leaves no container / unit / net unit / net dir. **S2** the full team (9 roles + lead = 10 panes): RAM and pids, ten timed Take controls, Stop. **S3** a web-UI restart (`restartApp`) mid-run: what the in-container `up` does (measured on the real app: it keeps running, because the exec's `conmon` lives in `libpod-conmon-<id>.scope`, not in the service cgroup, and ends by itself inside its deadline), and that Stop through the new app process still removes the container. **S4** a real `deploy-team-setup.sh` rename swap while a container is starting: the exec refuses with the audit `container_team_exec_refused {code: owner}` and nothing starts; **S5** the next start after the swap works.

### Cleanliness after any run

`podman ps -a` (no `hspike-*` / `herdr-webui-*` containers), `podman images` (only `debian:13-slim`, and `localhost/herdr-webui-agent` if you built it on purpose),
`systemctl --user list-units 'herdr-webui-*' 'hspike*'`, `ls /tmp/hspike* /tmp/hw-run-*`, and the real `~/.local/share/herdr-webui/container-*` untouched.

### Not checked here (the owner's manual list)

A real `pi` turn with the real Claude token and Ollama key; the quota guard (it does not wait in containers); a signed commit and a push with the dedicated key to the real Git server; real allowlisted traffic (Claude, Ollama, a Git server over ssh, GitHub); memory and CPU feel; a reboot; other hosts (SELinux, cgroup v1, other Podman versions, a uid other than 1000, other architectures); the `Host:`-header fronting residual; an `activating` or loaded-but-inactive unit state; a killed `conmon`.
