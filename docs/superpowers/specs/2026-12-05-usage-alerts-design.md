# Push alert when a usage limit is nearly used up

Status: design rev 2 (after Opus design + security reviews), awaiting the owner's approval. Date: 2026-12-05. Size: a small change on top of the groundwork (S0) and the snooze.

## Intent
The usage meters show the Claude and Ollama limits only when the owner looks. A push when a limit is nearly used up gives time to slow down.

## Goals
- **One push per window** when it passes **90 % used** (fixed; the owner only has a switch, default **on**). Windows: Claude 5-hour and 7-day; Ollama legacy session and week; Ollama credits (share used).
- A fixed text from a fixed vocabulary, e.g. "Claude 5-hour limit: 90 % used": the window name and a whole percent, nothing else. Tapping it opens the app.
- It **respects snooze and quiet hours** (the same `isQuiet`) and the global alert budget.

## Non-goals
A pace-based alert, thresholds other than 90 %, a second alert at 100 %, per-window settings, history, opening Settings > Usage from the alert (Settings is a panel, not a route).

## Anti-goals
Repeating alerts for one window (flapping readings, a restart); an alert from a stale or garbage reading (percent over 100, allowance 0); any data in the payload besides the window name and an integer; an alert flood when several windows cross at once; any alert from a reading whose window already reset.

## Dependency check (reviewer)
The usage code is still labelled "SPIKE" in its comments, and the Claude `utilization` unit was an assumption. The owner's first real reading (5-hour 0.35 and 7-day 0.08, shown as 35 % and 8 % on the real page) confirms the 0..1 fraction, and the plan's first step re-checks it against the current real cache file; the detector clamps to 0..100 anyway.

## Design
- **Setting** (groundwork `settings.put`, key `usageAlert`): `{ on: boolean }`, default `{on:true}`, audit `settings_change {key:"usageAlert", on}`.
- **Detector** (server, a pure function over the `Usage` value plus `now`, in its own module; wrapped in try/catch inside the usage `onChange` listener so a throw can never break the usage service or the hub; **also run on a settings change** when the switch is turned on). Per window: `usedPct = Math.round(clamp(x, 0, 100))` (Claude `utilization * 100`; Ollama legacy `100 - remainingPercent`; credits `100 * (1 - balance/allowance)` only when `allowance > 0`; a non-finite result skips the window). It requires the state `ok` **and its own staleness check**: `now - updatedAt <= 6 h` (the stale state is only recomputed when the file changes, so a frozen reading must not stay "ok" forever) and `resetsAt > now` (a window that already reset never alerts); **no `resetsAt` means no alert** (credits use the period end).
- **Once per window, bounded memory:** a `Map<windowName, lastWindowEnd>` (at most 5 entries). A window alerts when `usedPct >= 90` and it is not armed-off: it re-arms **only when the new `resetsAt` is greater than the stored one (rounded to 10 minutes, so jitter does not re-arm) and in the future**. Memory is in-process: a restart can repeat at most one alert per window still above 90 % (documented).
- **Caps:** each crossing sends its own alert, at most **3 usage alerts per hour** in total (a small budget); crossings beyond the cap, and crossings dropped by snooze/quiet or the global budget, are still **marked as alerted** (no alert follows later for a window that is still high).
- **Push path.** New shared `buildUsagePayload(window, pct): string | undefined` (a validated union: `window` in `claude5h | claude7d | ollamaSession | ollamaWeek | ollamaCredits`, `pct` an integer 0..100) and `PushService.deliverUsage` sharing the fan-out (`sendAll`, tripwire, audit `push_sent {kind:"usage", ...}`), urgency normal. **Service worker:** a `usage` branch BEFORE the id check: `Object.hasOwn(WINDOW_LABELS, d.window) && Number.isInteger(d.pct) && 0 <= d.pct <= 100`, body from the fixed label map and the integer, tag `hw-usage-<map key>` (never the raw string), `data` empty so `notificationclick` opens the app root; anything else keeps the generic notification, so **exactly one notification on every path**; an old cached worker also falls back to the generic notification.
- **UI:** one switch in the Notifications section with the line "One alert per window at 90 %. Stale readings never alert."

## My calls (owner may change)
Fixed 90 %; default on; 3 per hour; in-memory memory of alerted windows; the alert does not deep-link.

## Testing
Unit: `usedPct`/window keys per type (Claude, Ollama legacy, credits incl. allowance 0 and balance above allowance, stale, unconfigured, garbage and over-100 numbers, missing/past `resetsAt`), the detector (crossing once, flapping around 90, a later `resetsAt` re-arms and an earlier or equal one does not, jitter inside 10 minutes, three windows together hit the cap, dropped crossings are marked, a settings change triggers a run, the map stays at most 5, a forced throw is swallowed), `buildUsagePayload` and the service worker (fixed text, malformed variants fall back to generic, one `showNotification` on every path, no URL from the payload), snooze interaction, the real-file unit check. e2e: with a fake Claude usage file at 95 % the server logs one `push_sent kind usage` (fake keys, no network) and a second run in the same window sends nothing. Not testable here: how it looks on a phone, the real `resetsAt` jitter.
