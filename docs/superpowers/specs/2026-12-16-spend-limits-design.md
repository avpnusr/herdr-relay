# Monthly spend limits per herdr session, with a soft pause [lc55]

Status: built (v2, builder check by the architect: 6 questions, 5 settled by the lead, 1 for the owner). Size: a project.

## Intent and why

An agent team can burn a lot of money while the owner is away. The owner wants to set a **monthly limit per herdr session**. When the session reaches it, its agents **finish their current model call and then wait before the next one** (a soft pause, nothing is killed) and the owner gets a **push alert**. The owner can resume with one tap. **No limit is the default**: a session without a limit just keeps working.

Prior art: Paperclip (agent control plane) has budgets with warning thresholds and hard stops; here the same idea is kept small and made soft. The quota guard (lc42) already proves the pause mechanism: a pi extension that waits at the start of a turn.

## Decisions by the owner (this conversation)

- Soft pause (variant B): finish the turn, then wait; a message (push) tells the owner.
- The limit is **per month** and **per herdr session**.
- A session can have **no limit**; then nothing changes for it.
- Resume: **both** editing or clearing the limit **and** a "Continue this month" button.
- Approach A: the server measures, the extension only obeys.
- The stall and runaway watchdog is a **separate second project** (idea `585d283d`), not part of this one.

## Goals

1. An optional USD limit per herdr session in Settings > Quota; empty = no limit.
2. The server sums each session's spend for the current calendar month (local time zone) from pi's own session files.
3. A warning push at 80 % and a push when the limit is reached (once each per session per month).
4. At the limit, the agents of that session wait before their next model call (pi's `turn_start` fires before every model call, so the pause can land between tool calls of one run) until the owner continues, raises or clears the limit, or the month ends.
5. "Continue this month" lifts the pause for the rest of the month and keeps the limit for next month.
6. Everything fails open: if anything is unclear, no session is paused.

## Non-goals

- Hard stop or kill (`session.stop`). Nothing is ever killed.
- Per day, per team, per project, per provider or per model limits.
- Container sessions (their pi files live inside the container, like the timeline).
- Billed cost. The number is pi's own `usage.cost.total`, a **list-price estimate**: on this host it is non-zero for subscription models too (about 1,277 USD Claude, 1,007 USD Ollama, 26 USD Radius over 30 days). The UI says "estimate".
- History of past months, charts, export.
- Stopping a model call that is already running. One very long call can overshoot the limit; the docs say so.
- Pi sub-agent runs (child files deeper in the sessions folder): they are read, but they only count when they carry a marker, which needs the extension loaded in the child and `HERDR_SESSION` inherited. Not verified; until a live check shows it, their spend is unattributed and the limit under-counts it. The docs say so.
- The stall watchdog.
- Backfilling files written before the extension was installed (see Attribution).

## Anti-goals

A failure even if it works technically: a session is paused by mistake (partial read, stale file, a bug in the month arithmetic); an agent gets a new way to write files or reach the network; the pause can lock the owner out (server down, no phone).

## Constraints (from the project)

- No new dependency. `settings.json` keeps its strict validators. The extension is read-only like the quota guard, plus ONE marker line appended through pi (the guard already does this for its home marker).
- Same hardened reader as the timeline (`pisessionread.ts`): regular files of the service's user, no links, depth, caps, hostile lines skipped.
- The extension and the server never print or log session text. Push text is fixed text plus the session name and two numbers.
- Tests never touch the real home or the real pi.
- The extension is installed by the owner running the install script (like the quota guard), then running pis are restarted or `/reload`ed.

## Approaches considered

- **A (chosen): the server measures, the extension obeys.** A monthly scanner sums the cost per marked session; the server writes a small private state file listing the paused sessions; the extension reads it at each turn start. One authority, read-only extension, fails open. Cost: the spend lags by up to about a minute, so a limit can be overshot by a turn or two.
- **B: the extension measures.** Exact and instant, but every agent writes a ledger (multi-writer, editable, weakens the read-only stance). Rejected.
- **C: reuse the timeline scanner.** Its display caps (60 rows, bar limits, "incomplete") are wrong for money. It would need bypasses and become a second scanner anyway. Rejected.

## Design

### Attribution: the marker

The extension, at `session_start` of a pi that runs in a herdr pane (`HERDR_SESSION` set and a valid session name), appends **one** custom entry `herdr-session` with `{ name }` through pi's `appendEntry`, **every time** (new, resume, fork, reload: no dedupe, a repeated marker is harmless because the latest one wins; pi flushes it before the first reply). `HERDR_SESSION` is set in the pane environment (checked in this pane: it holds the herdr session name). The server attributes a reply's cost to the **latest marker above it in the same file**. Costs before the first marker of a file, and in files that never get one, are "unattributed": counted nowhere, never limited. **Consequence:** in the month the extension is installed, spend before a file's first marker is missed, so the limit under-counts that month. The Quota rows say "counting starts when the extension is installed" until the first full month. (Owner's call whether to add a fallback by team name later: out of scope.)

Fork files: replies and markers older than the file's header time are copied history and are ignored (same rule as `usagetoday.ts`). A fork appends its own fresh marker at its start, so its own spend is attributed.

### The monthly scanner (`src/server/usagemonth.ts`, new)

The walk is the one of `usagetoday.ts` (depth 5, because money must also count files in sub-folders), the reader is the shared hardened one; `FILES_MAX` is raised to 1000 for a month. Reads files with `mtime >= monthStart - 60 s` (monthStart = local midnight of day 1). Per file state: read position, the current marker name, fork time. Per line: a marker line sets the current name; an assistant reply with `message.usage.cost.total` (finite, 0..1000) and a timestamp >= monthStart adds to the current name's total. Output: `Map<sessionName, usd>` for the month, plus `partial` (a skipped line or a cap hit; it is only a flag and a note in the UI) and `reading` (not caught up). **Every one of these failures can only make the total too LOW, never too high** (forks and fork copies are cut, a skipped line is skipped), and per-file state is never purged while the month lasts. A month change drops all totals and re-reads. Single flight, 5 s cache, never throws. Memory only: after a restart a cold read takes about half a minute on this host.

A background warm loop (like the timeline's `warm()`): scan at once, every 5.1 s while `reading`, then once a minute.

### The evaluator (`src/server/budgets.ts`, new, pure core)

`decide(spend, limits, month, notified)` returns the list of paused sessions and the push events to send. Per session with a limit L and spend S:

- `S >= L` and the session has no `until === month`: **paused**; event `reached` once per session per month.
- `S >= 0.8 L`: event `warn` once per session per month.
- `until === month` (continued): never paused, no more events that month.

**Safety rules:** because an incomplete read can only under-count, a session may be **newly paused on any snapshot** (spend >= limit is true even as a lower bound). A session is **un-paused by spend** (it can only happen when the month changes or the spend is lower than before) only on a complete snapshot (`!partial && !reading`); otherwise the previous decision stays. A settings change that loosens (limit raised or cleared, continue) is applied at once from the last complete snapshot, because it can only lift a pause. A limit lowered below the current spend pauses at the next snapshot.

State file (`~/.cache/herdr-webui/budget-state.json`, next to the usage files, directory 0700, file 0600, atomic write): `{ v: 1, at, month, paused: [names], notified: { name: { month, warn, reached } } }`. Rewritten every scan (so `at` is a heartbeat). `notified` is read back at start so a restart does not repeat a push. The extension reads only `paused`, `month` and `at`.

### The pause (extension, `deploy/budget-guard/`, new, installed like the quota guard)

At `turn_start`: read the state file (bounded, owner uid, mode 0600, at most 64 KiB, at most 200 names, strict parse). If the file is valid, `month` equals the local month key, `at` is no older than **10 minutes** and the pi's own `HERDR_SESSION` is in `paused`: wait in 1 to 30 s slices, re-reading each slice, set the status line `budget: paused (herdr-webui) - open Settings > Quota to continue`, notify once per 10 minutes. Leave the wait when the session leaves the list, the month changes, the file goes stale or invalid, or the turn is aborted. **Anything else: let the turn run.** A stale file means the server is not watching, so nothing is held. No network, no command, no write except the marker.

### Settings

New put key `budgets`, whole-value like `backgrounds`: `{ sessions: { [name]: { limit: number, until?: "YYYY-MM" } } }`. Name by the session-name rule, at most 200 sessions, `limit` finite 0.01..100000 with at most 2 decimals, `until` strictly `YYYY-MM` and not in the future. Audit line: counts only. Travels with backup and restore automatically. An absent session = no limit.

### Ask and answer

New ws ask `budget.get` (own 4/s window like `timeline.get`) answers `{ month, reading, partial, rows: [{ session, spent, limit?, state: "ok" | "warn" | "paused" | "continued" }] }`: every session with spend this month or a limit, at most 200, strict client validator. The client polls every 30 s while the Quota tab is open.

### Alerts

Through the existing push service, kinds `budget_warn` and `budget_reached`, plus an audit line. Snooze and quiet hours are honored **without dropping the alert**: an event is recorded in `notified` only after a push was actually handed over, so during quiet hours or snooze, or when the global alert budget or the usage-style hourly cap refuses it, it stays pending and is retried by the next evaluation (a minute later) until it is sent. The pause itself never waits for quiet hours. Text is fixed: "`<session>` has used 80 % of its monthly limit (est.)" and "`<session>` reached its monthly limit (`<limit>` USD est.). Its agents wait. Open Settings > Quota to continue." Tapping the push opens the app (like usage pushes: no target; there is no settings route); the text says where to look. The icon badge is not bumped (it counts activity-log rows). No new activity-log kind (the log has no screen; avoids touching its validator).

### UI (Settings > Quota, new section "Monthly limits (list-price estimate)")

```
Monthly limits (list-price estimate)        December
herdr-relay    87.40 of [ 150 ]  ok
docs-site      12.10 of [     ]  no limit
trading-bot   150.00 of [ 150 ]  PAUSED   [Continue this month]
```

One row per row of the answer plus every running session. Empty field = no limit. Editing saves on blur or Enter through `settings.put`. A paused row shows the button; a "continued" row says "continued until the 1st". Container sessions show "not supported". A line under the table says counting started when the extension was installed and a long turn can overshoot. No `style` attributes, all herdr text as text nodes, every existing test id kept.

### Failure behaviour

| Situation | Result |
|---|---|
| Server restarts | cold read in the background; old state file stays; nothing newly paused until a complete read |
| Server down for 10+ minutes | the extension ignores the file, nothing is held |
| State file missing, corrupt or wrong owner | the turn runs |
| Month changes | file month mismatch, the pause ends by itself; totals restart |
| Session deleted | its limit row stays until cleared; it has no panes to pause |
| Same name used for a new session | its spend adds to the same name (documented) |

### Security

The marker and the cost lines come from files of the service's own user (trusted labels, as for the timeline): anybody who can write those files can charge a name or hide spend. Nothing leaves the host except fixed push text with the session name and numbers. The state file is 0600 in a 0700 directory and is validated by owner and mode by the extension.

## What is left to the builder

Exact file names, test layout, the install script changes (baking the state-file path like the quota guard's four paths), wording of the UI texts, the shared validator module, the e2e flow, wiki pages (new "Spend limits" page, Quota tab, Security model, Known limits, README bullet, backup page).

## Open questions I settled myself (my calls)

- 80 % warning on, fixed.
- Pause when `spent >= limit`. The pause may land between tool calls (pi's `turn_start` fires before every model call).
- Stale file after 10 minutes is ignored.
- No activity-log kind; audit line plus push only.
- Under-counting in the install month is accepted and shown.
- Unattributed spend is shown nowhere.
- Walk depth 5, `FILES_MAX` 1000.
- Marker appended at every session start, no dedupe.
- Paused on an incomplete (lower-bound) snapshot, un-paused only on a complete one.
- A held alert is retried until a push is really sent.
- The push tap opens the app only.
