# Diagnostics tab in Settings [lc49]

Date: 2026-12-14. Status: built (the design review is folded in).

## Intent and why
The owner opens Diagnostics **without an error**, to answer two questions on a desktop or a phone: (1) *am I running the latest version?* and (2) *is the system healthy enough to receive another task?* So the page leads with a one-line verdict (**Ready / Busy / Not ready**) and the reasons, then the real disk numbers, then the versions.

## Goals
- A fifth Settings tab, **Diagnostics**, identical on desktop and phone (it reuses the existing tab strip and panel).
- A verdict with the reasons shown under it. Thresholds are fixed in code (the owner may change the numbers in review, not at runtime).
- **Disk in real gigabytes:** used, free, total and percent used, for the disk that holds the home directory, and for the root disk when it is a different one. Units (as `df`): `free = bavail*bsize` (what a user can really write), `used = (blocks-bfree)*bsize`, `total = blocks*bsize`, `percent = used/(used+free)`. The root disk is shown only when it is a different filesystem: a different `dev` alone is not enough (btrfs subvolumes and bind mounts get their own `dev`), so also skip it when `(bsize, blocks, bfree)` equal the home disk's.
- **Load and memory:** the 5 minute load per core (`os.loadavg()[1]`, so one test run does not flip the verdict; an all-zero `loadavg()` as on Windows = absent), cores from `os.availableParallelism()`, and free memory in GB of total (`os.freemem()` is MemAvailable on current Node: say so in a comment).
- **Quota** (Claude, Ollama, Radius: percent used or "n/a") and **herdr reachable** and **agents working / blocked**: shown from signals the client already has (usage message, session trees). No new server work for these.
- **Versions** (approach A, no new outbound connection): four commits side by side and one summary line:
  - *server running*: the commit of the checkout when the process started;
  - *checked out here*: the commit of the checkout now;
  - *web build on disk*: the commit written into `dist/web/build.json` by the build;
  - *this browser*: the commit baked into the app this browser loaded.
  Summary (a value that is absent is "unknown" and is never counted as equal): any of the four absent = "version could not be read" (the other values are still shown); with several values different at once (after a pull and a build without a restart) ONE line is shown, in this precedence: absent, then checked out ≠ running, then build ≠ running, then browser ≠ build, else same. All four present and equal = "everything is the same version"; checked out ≠ running = "newer code is checked out, restart needed"; build on disk ≠ running = "the web build is not from the running code, rebuild/restart"; browser ≠ build on disk = "reload this app" (an old cached app on a phone).
- Uptime of the server process (`process.uptime()`, monotonic).

## Non-goals / anti-goals
- No call to Gitea, GitHub or any other host (approach B was declined). No herdr/pi agent version (C was declined).
- No paths, no usernames, no hostnames, no file names, no command output on the page or in the message. Only fixed words, integers and 7-character commit ids.
- No audit line per ask. No unauthenticated health endpoint (`/healthz`): everything is behind the login.
- No settings, no thresholds editable at runtime, no history, no graphs, no alerts from this page. It does not start or stop anything.
- Never a reason to refuse a task by itself: the verdict is advice, nothing is blocked by it.

## Constraints
- No new dependency. Node built-ins only (`node:fs` `statfs`, `node:os`).
- Same login and origin rules as every ws message. A new client message has no payload and a fixed rate window.
- Existing test ids and behaviours stay; the tab list stays the one source (`web/src/settingstabs.ts`).
- CSP: no `style` attributes; all text as text nodes; colours only from palette tokens.
- The running commit is read once in `main.ts` at boot and passed in (never lazily at the first ask: a pull between start and first ask would otherwise read as "running").
- The server runs from the checkout (`ExecStart=.../herdr-webui/src/server/main.ts`), so "running" = the checkout's `HEAD` read once at start.

## Approaches
1. **Poll on demand (chosen).** The tab asks when it opens, every 15 s while visible, and on a Refresh button. The server computes the snapshot per ask, no background timers.
2. **Server push on a timer.** Constant work and traffic for a page nobody watches. Rejected.
3. **HTTP GET endpoint instead of a ws message.** Works, but every other settings-like exchange already uses the ws message pair and its login/rate machinery. Rejected.

## Design
**Message pair** (`protocol.ts`): client `{ t: "diag.get" }` (only `t`), server `{ t: "diag"; diag: Diag }`.
```
Diag = {
  uptimeS: number,
  versions: { running?: string; checkout?: string; build?: string },   // 7 hex chars or absent
  disks: { id: "home" | "root"; usedB: number; freeB: number; totalB: number }[],   // 0 to 2 entries (a failing statfs drops that disk)
  load5?: number (absent when unknown), cores: number, memFreeB: number, memTotalB: number,
}
```
- `src/server/diagnostics.ts`: a pure `collectDiag(seams)` (seams: `statfs`, `os`, `readHead`, `readBuild`, `now`, `startedAt`, `runningCommit`) so the tests use fakes. Every failing read yields an absent field, never a throw, and never a path in the message or the log.
- *Checkout commit:* the repo root is `new URL("../../", import.meta.url)` of `diagnostics.ts` (like `staticDir` in `main.ts`), never the cwd. Read `.git/HEAD` and resolve the ref file or `packed-refs` (no child process). `.git` as a FILE (`gitdir: ...`, a worktree) is followed one level; anything else unreadable, or a detached HEAD that is not 40 hex = absent. *[call]* **Hardening:** a ref must match `/^refs\/[A-Za-z0-9._\/-]{1,200}$/` with no `..` segment; files are opened `O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, must be regular files (`fstat`) and are read at most 4 KiB (`packed-refs` at most 1 MiB, else absent), so a planted FIFO or symlink can neither block the event loop nor leak content; only the first 7 characters of a `/^[0-9a-f]{40}$/` match ever leave. Loose ref first, then `packed-refs` (skip `^` and `#` lines). In a worktree the refs live in `commondir`: read it, or report absent (documented). Reftable repos = absent.
- *Disks:* `statfs` of the home directory (and of `/` when it reports a different `dev`; compare `statSync(...).dev`).
- *Build commit:* the build writes **`dist/build.json`** = `{ "commit": "<7 hex>" }` (one level ABOVE the served `dist/web`, because `dist/web` is served without a login; the server reads it by the path of `staticDir/..`) and defines `__BUILD_COMMIT__` for the client (a vite plugin with `apply: "build"` in `web/vite.config.ts`: `execFileSync("git", ["rev-parse", "HEAD"])` for the FULL hash, then `.slice(0, 7)` (`--short=7` can return 8+ characters and would never compare equal); the file is written in `closeBundle`; when git fails the file is deleted, because `emptyOutDir` clears only `dist/web` and a stale file would claim "same"). The client reads it behind `typeof __BUILD_COMMIT__ !== "undefined"` (declared next to `__BUILD_ID__`); undefined (dev server, unit tests) = absent. *[call]*
- `ws-handler.ts`: `diag.get` gets its **own** fixed 4/s per-connection window so the 15 s loop and Refresh clicks never starve `activity.list`/`activity.clear`. The window code is the one existing helper made a small factory (`askWindow(ref)`, used by activity and diag; the activity behaviour stays byte for byte). The `limit` error carries `ref: "diag"` and the client keeps its last snapshot (the activity hook is NOT reached). Answers from `ctx.diag()`; `askWindow(ref, perSec)` is `activityAskAllowed` lifted verbatim inside `runConnection` (the containers window has a different reset order and stays as is); a failure answers nothing new (the client keeps its last snapshot and shows "no answer"). `diag.get` is NOT replayable (`isReplayable` in `ws.ts` stays as is): the client loop restarts itself on reconnect. *[call]*
- **Errors and skew:** `store.ts` gets a `case "diag"` with a validator (finite numbers, commits `/^[0-9a-f]{7}$/`, at most 2 disks with id `home`|`root`); a malformed message keeps the last snapshot. An error with `ref: "diag"` is handled BEFORE `failInFlight` and never reaches `lastError`. `ws-handler.ts` maps any malformed `diag.*` message to `ref: "diag"` (next to the existing `activity.` rule), never a bare `bad_request`. **Version skew:** after `npm run build` without a restart the browser runs the NEW app against the OLD server, which answers `diag.get` with a `bad_request`: when no `diag` reply arrives within 5 s of an ask the loop stops until the next reconnect and the page says "No answer: the server is probably older than this app, restart it". **Refresh** is disabled while an ask is in flight.
- **Plumbing:** `diag` is an optional member of `ServerDeps` and of the `runConnection` ctx (like `containers`), so existing fixtures keep working (`http-fixture.ts` adds a fake).
- **Client:** `web/src/diag.ts` (signals `diagSnapshot`, request every 15 s while the tab is visible, stop on unmount/hidden) and a pure `diagverdict.ts`: `verdict(snapshot, usage, trees)` returns `{ level: "ready"|"busy"|"notready", reasons: string[] }`. `settingstabs.ts` gets `{ id: "diagnostics", title: "Diagnostics", sections: ["diagnostics"] }`. `SettingsPanel.tsx` needs no special case: one `SECTIONS` entry `{ id: "diagnostics", title: "Diagnostics", rows: [{ id: "status", title: "Status", Control: DiagnosticsTab }] }` renders through `layoutTab` like every other tab. **Tab strip:** five tabs do not fit 351 px (about 5 characters each); the fix is CSS only (`app.css` ~l.453): `.settings-tabs { flex-wrap: wrap }` and the tab button `flex: 1 1 auto` without the ellipsis, so the phone shows two rows with every label whole and the desktop panel (420 px) stays one row. *[call; replaces the earlier "Health" label]*
- **Verdict rules (owner may adjust in review).** Inputs come from what the client already holds, except disk/load/memory/versions (the new message):
  - *Agents working / blocked:* from `SessionSummary.counts`, which the hub fills for EVERY session (trees exist only for the sessions this client follows), summed over the `running` sessions. *[call]*
  - *herdr:* **Not ready** only when NO session is `running` and at least one is `disconnected` or `incompatible`. A lost session next to running ones is a **Busy** reason. `stopped` sessions are deliberately off. No session at all = n/a. *[call]*
  - *No fresh data:* when the connection is `down`, or the last snapshot is older than 45 s, the verdict is **Unknown, no connection**, never Ready from stale data.
  - *Quota percent per provider:* reuse `usageformat.ts` (`windowAt`, `creditsUsed` (exported for this), `radiusIsStale`) so a window past its `resetsAt` counts as 0 and a stale reading is n/a; use the corrected `nowMs()` of `clock.ts`, never `Date.now`. A provider is NOT exhausted while money is left (Ollama `purchasedUsd > 0`, Radius `overflow` with `available > 0`). *[call]*
  - *Not ready:* the herdr rule above; free disk below `min(5 GB, 5 % of the disk)` (the SMALLER limit wins, so a big disk is not called not-ready at 40 GB free); **every** provider with a known reading exhausted.
  - *Busy:* free disk below `min(20 GB, 15 % of the disk)`; **any** known provider > 90 %; load5 / cores > 1; memFree / memTotal < 10 %; a lost session next to running ones.
  - else *Ready*. Agents working/blocked are shown, not scored. Unknown inputs (no snapshot yet, usage unconfigured) never worsen the verdict; they show "n/a".
- **Look:** verdict line first with a coloured dot (existing status tokens), then rows `Disk home 412 GB free of 931 GB (519 GB used, 56 %)`, quota, load/memory, herdr/agents, versions (four rows + summary), uptime, Refresh. Phone: one column, no horizontal overflow at 390 px; every row wraps.

## Tests
Server: `collectDiag` with fakes (plus the hardening: a FIFO, a symlink, an oversized or `..` ref, a 40-hex mismatch) (all fields, each failing read absent, a second disk only when `dev` differs, a hostile or odd HEAD ref never escapes the repo); ws: `diag.get` answers once, shares the rate window, only `t` accepted; no path/host strings in the message (positive control with a fake that returns one). Client: verdict table (each rule, boundaries, unknowns), version summary table, tab list, request loop (15 s, stops on hide/unmount), source pins (no `style=`, test ids). Build: `build.json` is written and has 7 hex chars (a script test or the e2e). E2E (assert versions as: all present and 7 hex, browser == build, running == checkout; NOT all four equal, a commit can land between build and test; update the tab-id list in the `harness.ts` comment): every tab has `scrollWidth <= clientWidth` at 390 px and at the largest text size; one test that 4 `diag.get` + 1 `activity.list` in one second still gets the list answered; open Settings > Diagnostics on desktop and 390 px; verdict and the disk row appear; Refresh works; header does not overflow; the four versions are equal on a fresh build.

## Known limits (to be documented)
- The build commit is `HEAD` at build time: a build made from uncommitted changes, or a checkout whose files were changed after the build, still shows "same". This is a version check, not a content check.
- Only commit ids are compared: it says nothing about whether newer commits exist on Gitea or GitHub (approach B was declined).

## Left to the builder
Exact wording of the reasons, the rounding of GB (one decimal), the file split, the colour token per level and the page layout details.
