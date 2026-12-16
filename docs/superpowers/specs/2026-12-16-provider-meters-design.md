# Provider meters: one quota model for every provider (design)

Status: built (v3, after the architect's review of v1 (1 P0, 6 P1, 7 P2) and of v2 (0 P0, 3 P1, 4 P2); all taken, see
"Review notes"). Awaiting approval. First step of making the project useful to people
other than its author: the Meter model and the UI name no provider.

## Problem

The usage feature is three hand-written special cases. Claude, Ollama and Radius each have their own type in
`src/shared/usage.ts`, their own parser, their own chip function and Settings block (`web/src/usageformat.ts`,
`web/src/SettingsPanel.tsx`, the hard-coded rows `claude`, `ollama`, `radius` of the Usage tab) and their own cache
file. The pace logic and the tick on the bar exist for Claude only, because only Claude carries a window length.
Someone whose pi uses other providers gets no meter for them, and adding one means a fourth copy of all of it.

## Goal

1. **One meter model.** Every provider is reduced to the same small structure; the chip, the Settings rows, the
   pace sentence and the tick read only that structure. Every meter that knows its window gets a tick.
2. **Every provider in pi can get a meter.** Real numbers where the provider offers them, an estimate from pi's own
   cost records where it does not (the budget fallback).
3. **The bottom bar scales.** Many providers must not break a phone screen.
4. **The Meter model and the UI are provider-neutral.** Radius, Claude and Ollama become three adapters of the same
   kind as any later one. The Radius overflow guard, failover and the model allowlist of the team feature stay where
   they are (they name providers on purpose) and are not touched.

## Non-goals

- The quota guard, usage alerts, Diagnostics and failover keep reading the legacy readings (`usage.ollama`,
  `usage.claude`, `usage.radius`). Generalizing them is a later step (it needs a decision about which provider is
  "home" and which is "overflow").
- No generic "poll this URL" adapter: a user-typed URL would make the server send a key to an arbitrary host. Hosts
  stay hard-coded per adapter. A new real API means a small code adapter.
- No new dependency, no new network host, no new key file.

## Where the meters are computed: on the client, from the readings the server already pushes

The legacy readings stay the one source of truth, now and later. The adapters are **pure client functions**
`(u: Usage, nowMs: number) => Meter[]` (next to `usageformat.ts`); `nowMs` is the server-corrected clock the page
already keeps (`useNow`, fed by `setServerNow` in `store.ts`), read once per render and shared by the status bar and
the Settings panel. Reasons, all found in the code:

- Time-derived states are computed on the client with its own clock: a window that has reset (`windowAt`), a stale
  Radius reading (`radiusIsStale`: the server's `ok` is not re-pushed while the file is unchanged), the redraw at
  the next reset (`refreshAtNextReset`). A server-computed meter would freeze between pushes.
- The server pushes only when the payload changes, `isUsage` (`web/src/store.ts:43`) requires the legacy
  `ollama` and `claude` fields, and the guard line, Diagnostics and `shoot-docs.mts` read them.
- Stage 1 therefore needs **no wire change, no version skew and no `isUsage` change**.

Only stage 2 adds an additive optional field to the push, for budget readings (see there).

## The meter

```ts
type MeterState = "ok" | "stale" | "unconfigured" | "unauthorized" | "rate_limited" | "unavailable";
// An error state does NOT empty `windows`: the chip becomes a text chip, the Settings rows still draw the last reading.
interface MeterWindow {
  id: string;            // "5h", "7d", "session", "week", "credits", "budget": short lowercase word, unique per meter
  label: string;         // fixed by the adapter: "5-hour", "Session", "Week", "Included credits", "Budget (month)"
  usedPercent: number;   // 0..100, clamped
  resetsAt?: number;     // epoch MILLISECONDS (pace() takes seconds: convert at the call)
  windowSec?: number;    // length of the window; absent = no pace and no tick
  chipLabel?: string;    // the chip label for this window: "claude 5h" (Claude), "ollama" (Ollama: today's chip says "ollama", never "ollama session")
  chipValue?: string;    // the chip text when "N%" is wrong for it ("$41" for a credits balance, "0% · reset")
  aria?: string;         // the chip's screen-reader sentence for this window (each source has its own today)
  raw?: string;          // an unmodified source value shown as "raw 0.42" in the Settings row (Claude's utilization)
  reset?: boolean;       // the window is KNOWN to have reset (the adapter sets usedPercent 0); no tick, no pace, the row says "Reset"
  resetNote?: string;    // the sentence under a reset row ("Reset; the next reading arrives with the next Claude request.")
  text?: string;         // the row's right-hand text when "N% used" is wrong ("92% left", "$41 of $60 left")
}
interface Meter {
  id: string;            // UI key and test-id suffix, unique: "claude", "ollama", "radius" for the three adapters, "budget-<provider>" for a budget
  providers: string[];   // the pi provider ids this meter speaks for ("claude-bridge", "ollama-cloud", "radius", ...); never interpreted, used for dedupe and discovery
  title: string;         // the Settings block title ("Claude", "Ollama", "Radius"; the provider id for a budget): SECTIONS has no per-meter title
  source: "api" | "headers" | "budget"; // "budget" is an estimate: the UI says "est."
  state: MeterState;
  checkedAt?: number;    // epoch ms
  partial?: boolean;     // the numbers are incomplete (a scan hit its cap): the UI says "incomplete"
  note?: string;         // one fixed adapter sentence: the state's explanation or setup hint ("install the usage-export extension...")
  lines?: string[];      // short fixed adapter lines under the bars ("as of 3 min ago", "purchased $24", "(stale)")
  windows: MeterWindow[];// 0..4; the FIRST is the one the chip shows; 0 only for "unconfigured" or an error before any reading
}
```

- **State drives the chip, windows drive the rows.** While `state` is `unauthorized`, `rate_limited` or `unavailable` the
  chip is a text chip even if `windows` holds a valid last reading, exactly as `radiusChip` lets the poll state
  override a good reading today (`usageformat.ts:341-345`); the Settings rows still draw from `windows` plus `note`.
  `unconfigured` hides the chip. The Settings block always renders: the setup hints of today ("set `ollamaKeyFile`",
  "install the usage-export extension") are what a new user needs and are kept.
- **One table maps state to chip text and level**, copied from today's code: `unauthorized` -> "<label> key rejected"
  (crit, not dim), `rate_limited` -> "<label> busy" (warn, dim), `unavailable` -> "<label> unavailable" (warn, dim),
  `stale` -> the value plus its age, dim, `unconfigured` -> no chip. The chip `aria` and the label per window come from
  the adapter (`MeterWindow.chipLabel`, `aria`), so each source keeps its own sentence.
- **The Claude adapter ignores `claudePoll`.** The web renders no Claude poll state today (no `claudePoll` use in
  `web/src`); mapping it to a `MeterState` would add a "claude key rejected" chip that does not exist now. Radius maps
  `radiusPoll` as today (`no_key` hides the chip and keeps the panel note; `unauthorized` is the crit text chip).
- **Pace and tick** come from the existing `pace()`. A window without `resetsAt` or `windowSec` draws its bar and no tick
  and no pace sentence; the app never invents a length. `usedPercent` is a percent, `pace()` takes a fraction.
- Everything per-source that Settings shows today (Claude raw utilization and `status`, Ollama "purchased $X", the
  Radius "(stale)" text and "agents do not switch" note, the quota guard summary line) stays: through `lines`, `note`
  and the legacy readings that `QuotaSummaryLine` keeps reading.
- `id`, `providers` and labels are untrusted text: text nodes only, pattern `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` for
  ids, at most 16 meters.

## Sources (adapters)

An adapter turns one source into zero or one `Meter`. For one provider set the first source with data wins; a
budget is offered only for a provider no other meter covers (**dedupe on the provider set**: a meter claiming
`["claude-bridge", "anthropic"]` hides a budget for either).

| Source | What it reads | Today |
|---|---|---|
| `api` | the server GETs a fixed host with a key from a 0600 key file | Ollama (`ollama.com`), Radius (`radius.pi.dev`), and Claude's OAuth poller |
| `headers` | the `usage-export` pi extension records rate-limit response headers of one provider into a 0600 file | Claude (`anthropic-ratelimit-unified-*`) |
| `budget` | the user sets an amount and a period per provider; the server sums pi's recorded cost of that provider since the period began | any provider without another meter |

### The three existing adapters

Pure mappings of the legacy readings; the only behavior change in stage 1 is the tick and pace for Ollama:

| Adapter | Windows | `windowSec` |
|---|---|---|
| Claude (`providers: ["claude-bridge"]`) | `5h`, `7d` (utilization x 100), chip window = first known | 18 000, 604 800 (as now) |
| Ollama, legacy plan (`["ollama-cloud"]`) | `session` (100 - remaining), `week`; chip shows the session | 18 000 and 604 800: Ollama's pricing page states 5-hour sessions and 7-day weeks (known to us through a third-party summary; the code so far only asserts caps of 6 h and 8 d). **No tick when `resetsAt - checkedAt` exceeds `windowSec`**, so a plan with other windows shows no wrong tick. A real reading fits (08:00Z session reset, Sunday 00:00Z week reset) |
| Ollama, credits plan | `credits` (allowance - balance), chip value `usd(balance)` | `until - from`, exact, from the payload |
| Radius (`["radius"]`) | its monthly plan credit (used / allowance), `(stale)` as today | **none in stage 1**: the client reading has `periodEnd` only. The tick follows in stage 1b, once a real reading shows that the membership carries `current_period_start` (see Stages); never a calendar-month guess |

Every state of today's chips keeps its text and level: unauthorized ("ollama key rejected"), rate_limited ("ollama
busy"), unavailable, stale (dim), reset ("0% · reset"), unconfigured (no chip), `no_key` (no chip, panel note).

### The budget fallback (stage 2)

For a provider pi uses that no other meter covers, the user may set a budget in Settings > Usage:

```ts
budgets: Record<string /* provider id */, { amountUsd: number; period: "day" | "week" | "month"; resetDay?: number }>
```

- Stored as a normal setting (a `PutDef` in the validator table of `src/shared/settings.ts`, mirroring `backgrounds`:
  the whole value, canonical sorted equality, `Object.hasOwn` keys, a null-prototype build), edited through
  `settings.put`, so it works from a phone. At most 16 entries, `amountUsd` 0.01..1 000 000, `resetDay` 1..28 for
  `month` (a billing day, default the 1st), the week starts on Monday. Boundaries are in the server's time zone,
  computed with the `Date` constructor (as `midnightOf` in `usagetoday.ts`), never by adding 7 x 86 400 s.
  `quotaGuard` stays exactly `{on, percent}`. A rollback to an older server drops `budgets` on its next write (it
  copies only keys it knows): documented.
- `used` = the sum of `message.usage.cost.total` of that provider's assistant replies since the window began (the field
  the *Today by session* scanner already sums; every assistant reply carries `message.provider`). `windowSec` is the
  real length of the current window, so tick and pace work.
- `source: "budget"`: chip value and rows say "est."; a footnote says it is estimated from pi's cost records and may
  differ from the bill.
- **Scale.** This host holds 934 session files, 715 MB, 669 of them touched in the last 30 days: far more than the day
  scanner's caps (300 files, 20 000 entries). So the collector is not the day scan with a longer window:
  - its own caps (files and entries), and when a cap is hit `partial: true` ("incomplete"): an under-count is never
    shown as fact;
  - incremental per file (size plus offset), keeping per-file per-provider **local-day buckets** (`provider ->
    day -> dollars`): a window is a sum of buckets, a window roll drops old buckets without re-reading a file, a
    month is not re-read every midnight. The bucket day is the local `YYYY-MM-DD` built from the `Date` fields
    (never `ms / 86 400 000`, so a DST change cannot shift a day) and is taken from each reply's own entry
    `timestamp`, so a file that grows after a day roll is attributed line by line. **Every line is bucketed from
    offset 0** and filtering happens only when summing: a budget changed from day to month then needs no re-read.
    When the earliest window start moves back, newly eligible older files are read once;
  - the lc50 hardening rules unchanged (O_NOFOLLOW|O_NONBLOCK, fstat the same fd, lstat only, server uid only,
    realpath inside the sessions root, 4 MiB chunks, a line over 1 MiB skipped, never throws) and its fork filter
    (`parentSession`), so a copied history is not counted twice; a result cache of 30 s; the output is provider -> dollars
    only. The day scan is not changed. A shared reader for both scans is optional and decided in the plan.
- **Wire (the only wire change of the budgets).** An optional additive field of the push carries the budget readings
  (`{ provider, period, usedUsd, startsAt, endsAt, checkedAt, partial }`); an old client ignores it, `isUsage` is
  unchanged, a malformed field drops the budget meters only. The client ignores a reading whose `period` does not match
  its current setting and turns each other reading plus its budget setting into a `Meter`. In `src/server/usage.ts`
  the readings go into `payloadOf` **without `checkedAt`** (otherwise every 30 s scan pushes to every client; outside
  `payloadOf` nothing would ever push), `maybePush` builds them from the collector, and a `settings.put` of
  `budgets` triggers a scan and a push.
- **Discovery** (for the budget form) uses the cost records of the last 30 days only: provider names, never values.
  It does not read `models.json` (it holds provider `apiKey` values) or `auth.json`. A provider whose recent replies
  all cost 0 is listed as "pi records no price for it" and cannot take a budget. A provider covered by another
  meter shows no budget form. Providers with nothing to estimate (not used for 30 days) are not listed.
- **Known blind spot:** replies of agents in container sessions are not seen: container homes are separate
  (`containerassets.ts:425`), the scan root is the host's `~/.pi/agent/sessions`.

## The bottom bar

- One chip per meter, in a fixed order: `crit`, then `warn`, then the adapter order (`claude`, `ollama`, `radius`),
  then budgets alphabetically. The panes' providers are **not** used for ordering: the client has no provider per pane
  (`PaneNode` has agent and status, no provider or model).
- **Two chips on a phone, four on a wide screen, by CSS only** (no JS measuring, no `style` attribute). The alert
  chip is a `<button>` sibling of the usage chips inside `.sb-usage` (`StatusBar.tsx:57-63`), so `nth-of-type` would
  count it. Therefore the meter chips go in their own wrapper `<span class="meter-chips">` (`display: contents`) and
  only they are counted: inside the existing `max-width: 719px` block `.meter-chips > .usage-chip:nth-child(n+3)` is
  hidden, on wide `.meter-chips > .usage-chip:nth-child(n+5)`. Every chip stays rendered (a hidden one leaves the
  tab order and the accessibility tree, keeps its test id). Two `+N` chips sit OUTSIDE the wrapper (one per breakpoint,
  each with its own N, a count and no measurement, and the level of its worst hidden meter); the one that does not
  apply is hidden by the same media queries. A `+N` chip opens Settings > Usage, like a chip tap today.
- A chip is label, thin bar with tick, value, in today's markup (`usage-chip`, `usage-bar`, `usage-tick`).
- Test ids: `usage-<meter id>` for chips, `usage-panel-<meter id>` for Settings blocks. The three adapters keep
  `claude`, `ollama`, `radius`, so any selector keeps matching.

## Settings > Usage

The three hard-coded rows (`claude`, `ollama`, `radius` in `SECTIONS`, `SettingsPanel.tsx:202`) become ONE generated
row that renders a block per meter (the title is `Meter.title`), followed by *Today by session* unchanged;
`todayusage.test.ts:50` pins today's four rows and is updated with it. `QuotaSummaryLine` stays a legacy reader: a
fixed map from the meter ids `claude`, `ollama`, `radius` to their legacy readings decides which block shows it. A block shows its bars (with "tick = time elapsed in the window" when any window has a tick), the pace
sentence, reset times, `lines` and `note`. **Stage 2** adds the budget form (amount, period, reset day, "Remove
budget") and, once, a "No quota source" list for providers found by discovery that have no meter and no budget
yet ("Set a budget to follow it").

## Security

- No new host, key or file. The budget collector reads only pi's session files under the lc50 rules and emits
  provider -> dollars only. Discovery shows names found in cost records, never values.
- Budgets validated on the server at `settings.put` and on file read (strict ids, finite bounded numbers, enums);
  unknown or oversized values are dropped, warnings are fixed strings.
- All provider-controlled text (ids, labels) is rendered as text; no `style` attribute; the CSP is unchanged.
- Meters and the budget field carry numbers and short fixed words only: no key, path or header text.

## Stages

Each stage builds, passes the gate and is shippable alone.

1. **Client model.** `Meter` type, the three adapters as client functions, the chip row and the Settings Usage tab
   generated from the meters, the Ollama tick and pace sentence, the CSS overflow with the `+N` chips. No wire
   change, no server change. Radius ships with no tick.
1b. **Radius period start** (small, server and wire, only after a real reading shows `current_period_start`): the
   parser keeps it (`parseRadiusReading`, `RadiusFile`, the copy in `src/server/usage.ts`), `RadiusUsage` gains an
   optional `periodStart`, the Radius adapter turns it into `windowSec`. Not started without the real reading.
2. **Budgets.** The setting and validator, `providerspend.ts` (own caps, day buckets), the additive push field,
   discovery, the budget form and the "No quota source" list.
3. **More `api` adapters**, one at a time, each against a real key of that provider (none is planned).

## Tests

- Mapping table: each legacy reading to a `Meter` for every state (ok, stale, reset window, unconfigured,
  unauthorized, rate_limited, unavailable, `no_key`), a reading without `resetsAt`; chip text and level equal to
  today's. Mutation check: a wrong `windowSec` fails a test.
- `pace` and tick for Ollama session, week and credits and the `resetsAt - checkedAt > windowSec` rule; Radius with and
  without `current_period_start`.
- Chip order and overflow: 1, 2, 4, 5, 16 meters, each `+N` and its level, the three test ids kept.
- Pins that flip on purpose or must follow (listed here so the plan does not forget them): `web/src/css.test.ts`
  (l.210-212, 394-395), `web/src/todayusage.test.ts:50`, `web/src/usenow.test.ts:17-25`,
  `web/src/usageformat.test.ts` (l.159, 170-171 pin "Ollama has no tick/pace"; l.175 deep-equals the whole chip including `aria`), and `scripts/shoot-docs.mts`
  (l.193-197, 318-323). No e2e test uses usage selectors today, so **a new e2e case** is part of stage 1 (several
  stubbed meters, the overflow chips on both widths); another in stage 2 (a budget meter).
- Stage 2: `providerspend.ts` against temp session trees (day, Monday week, `month` with `resetDay`, a DST change, a
  symlink and a foreign-uid file skipped, a line over 1 MiB skipped, a fork not double counted, incremental rescans
  read only new bytes, two providers summed separately, a cap hit gives `partial`, a window roll reads no file),
  `settings.put` rejects bad budgets and keeps `quotaGuard` exactly `{on, percent}`. Tests never touch the real
  home or `~/.pi`.
- Docs: `docs/wiki/Usage-and-quota.md` (it records "Ollama has no tick because the window is not published" and is
  rewritten for the new rule), screenshots of the Settings usage block.

## Known limits (to document)

- Ollama's 5-hour and 7-day windows come from a secondary source; the `resetsAt - checkedAt` rule hides a wrong tick.
- A budget is an estimate from pi's cost records. For a flat-rate provider the recorded cost is notional: the
  claude-bridge default is a price of 0, and a pi-side override can give its replies an API-style price (on the
  author's host: 2342 replies, $97 in a day, never billed). Such a provider normally has a real source and so no
  budget; a provider whose recorded costs are all 0 cannot take one.
- A credits balance without a period has a bar and no tick.
- Spend of agents in container sessions is not counted.
- The guard, alerts, Diagnostics and failover still know three providers.

## Review notes (what the reviews changed, and one disagreement)

Second review (v2): READY WITH FIXES, all taken. The Radius tick needs a server and wire change, so it left stage 1
(N1, stage 1b); an error state keeps its windows and the Claude adapter ignores `claudePoll` (N2); the overflow uses a
`display: contents` wrapper because the alert chip would break `nth-of-type` (N3); adapters take `nowMs` (N4); chip
label, `aria` and title per source plus one state-to-text table (N5); the budget push is wired into the change test
(N6); day buckets keyed by local date from each reply's timestamp, all lines bucketed (N7); the claude-bridge cost
wording (see below).

Taken: the model lost states, notes and chip values (P0-1) and gained them; adapters moved to the client (P1-1, P1-2,
which also removes the "drop the old fields" plan and the stage-1 wire change); no ordering by open panes (P1-3);
collector caps, `partial`, day buckets and the Date-constructor boundaries (P1-4); `providers: string[]`, dedupe on a
set and `budget-<provider>` ids (P1-6); the Ollama and Radius window rules (P2-1, P2-2); the Claude source is `api`
and `headers` (P2-3); the unit note (P2-4); the pin list and the e2e gap (P2-5); the container blind spot (P2-6); goal 4
scoped (P2-7); discovery from cost records only (decision 5).

Settled: P1-5 said claude-bridge registers a cost of zero. The installed bridge (0.13.3) does (`src/models.ts:73`), yet
on this host every claude-bridge reply of today carries a nonzero cost (2342 replies, $97.07), so a pi-side override
prices them. The architect withdrew "zero on this host". The spec says "may carry a price or 0"; the rule "all costs 0
means no price" covers a fresh install.

## Open decisions (recommended default first)

1. Budgets are edited in Settings and stored as a setting (default), or only in `config.json`.
2. A real source wins; a budget is offered only for a provider no meter covers (default).
3. Two visible chips on a phone, four on a wide screen, by CSS (default).
4. The week starts on Monday, a month on `resetDay` (default).

## Amendment: stage 1b built as a fixed period (lc52)

The owner stated that the Radius billing period is always 31 days and ends at `periodEnd`. The Radius meter therefore takes a fixed window length of 31 days (`RADIUS_PERIOD_SEC` in `web/src/meteradapters.ts`, through the same `fits` rule as Ollama: the reset must be ahead of the reading and of now, and not farther away than the window). No parser, server or wire change. Where the sections above say Radius has no tick, this amendment wins. Known limit: a period that is not 31 days makes the tick and the pace wrong; upgrade when the API's `current_period_start` is read.
