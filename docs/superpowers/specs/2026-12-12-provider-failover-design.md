# Provider failover (switch to Radius when a quota is used up)

Status: DRAFT for the owner's approval. Owner chose approach A and the Radius poll on 2026-12-12. Builder check done; results folded in at the end; owner decisions T1 and T2 recorded at the end; Opus review folded in.

## Intent
The quota guard today only waits: when the provider of the current model reaches the guard percent, the turn sleeps until the window resets. Several models are served by two providers (Opus 5.5 and Sonnet 5.5: `claude-bridge` and `radius`; GLM 5.3: `ollama-cloud` and `radius`). Instead of waiting, the session should move to the second provider, and, as the owner chooses, move back once the first one has room again.

## Goals
1. When the current model's provider is over the guard percent and the **same model id** exists on `radius` with room, the next turn runs on radius (same session, same context). No twin or radius has no room = today's behaviour (wait).
2. **Primary** = `claude-bridge`, `ollama-cloud`. **Overflow** = `radius`.
3. A setting `quotaFailover` with three values, chosen by the owner in the web UI settings next to the guard percent:
   - `return` (default): after the provider the guard moved the session away from has room again (5h / weekly reset), the next turn switches back.
   - `stay`: the session stays on radius until radius itself is over the limit, then moves to whichever provider has room (the primary if it has, else it waits for the earlier end).
   - `off`: no switching, the guard only waits (today).
4. Radius is measured like the other providers: a poll by the web UI server writes `radius-usage.json`; the guard reads it. Radius "over" uses the same guard percent.

## Non-goals / anti-goals
- No switching on error replies (an "out of credits" error from radius is not parsed in this change). Unreadable or stale radius numbers mean NO switch TO radius (see T1); a session already on radius with unreadable numbers keeps running.
- No model aliasing: twins are matched by the **exact model id** (`claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3`, `glm-5.3-flash`). No cross-model fallback (Opus -> Sonnet) ever.
- Never switch a session the guard did not move for `return` (a model the owner picked by hand on radius stays there).
- The guard never writes `settings.json`, never changes `defaultModel`, never touches other sessions.
- No cost accounting: Radius bills dollars (Opus is several times a GLM turn); the owner accepts it and sees `used / allowance` in the usage view.
- No change to the container sessions (v1: containers have no guard).
- Failure mode to avoid: a flip-flop between two providers each turn. Thresholds use one-way hysteresis (below).

## Verified facts (2026-12-12, read-only calls with the widened key; the key was never printed)
- Radius gateway `https://radius.pi.dev`. `GET /v1/context` -> `organization.id` (needs scope; works now). `GET /v1/organizations/{org}/billing/membership` -> `seats[]` with `tier`, `allowance`, `used` (USD), `membership.current_period_start/end` (ISO), `plan_overflow_enabled`, `tiers[]` with `model_ids` (the models covered by the plan). `GET .../billing/balance` -> `balance.available` (USD, pay-as-you-go credit).
- This host: Heavy tier, allowance 114, used 0, period 2026-12-12 to 2027-01-12, overflow off, balance 0.
- Radius credit resets once a month on the billing date; unused credit does not carry over (docs).
- Radius model ids equal the primary ids (`models-store.json`: `claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3`, `glm-5.3-flash`); provider id is `radius`, api `pi-messages`.
- pi: `pi.setModel(model)` is recorded in the session history and restored on resume; it returns `false` without auth. `ctx.modelRegistry.find(provider, id)` finds the twin.
- **Not verified:** that with overflow off a request after the plan credit is used up simply stops (the seat shows used 0); the shape of an exhausted seat; whether the key can also change the plan (its scopes are `gateway`, the org role is `owner`); whether `pi.setModel()` called inside `turn_start` takes effect for the turn that is just starting (spike, first plan step); the response shape when a seat has no allowance left; how `claude-bridge` behaves after a model change mid-session (its Claude Code SDK state is per provider, pi re-sends the context to the new provider).

## Design
All decisions stay in one pure function in `src/shared/quotaguard.ts` (browser-safe, no clock, never throws), used by the guard extension and the web UI summary.

### Decision function
`decideRoute({provider, modelId, turnIndex, nowMs, claude, ollama, radius, config, failover, home, primaryTwins})` returns `{run}`, `{switchTo: <provider>, label}` or `{wait: {untilMs, label}}`. `primaryTwins` = the primary providers that have the model id in the registry (fixed order `claude-bridge`, `ollama-cloud`); `radiusTwin` presence is the caller's check. `untilMs` is advisory: the guard re-decides every sleep slice (<= 30 s).

**Definitions**
- **Known / usable reading:** Claude file parsed; Ollama file fresh (<= 15 min, `ollamaKeyFile` set); Radius file fresh (<= 15 min) and valid. A provider with no usable reading is *unknown*.
- **Over:** the existing `decideWait` for claude/ollama (end = its window end); for radius `allowance - used <= max(5, allowance * (100 - percent) / 100)` (5 USD floor, owner decision T2), **and** (`plan_overflow_enabled` false, or `balance.available <= 0.05`); end = `membership.current_period_end`. Radius also counts as "no room" when the model id is not in the seat tier's `model_ids` and overflow is off or `available <= 0.05`.
- **Has room (for the target of a switch):** known AND not over. **Unknown never counts as room** for a switch TO radius (T1) and never for a switch back HOME.
- **Home has room (return/stay):** `decideWait` with `config.percent - 2` returns `undefined` on a usable reading (one-way hysteresis for the percent-based windows). The Claude 7-day window (`max(percent, 99)`) and `status rejected` get no hysteresis: they only fall at their reset. **When radius itself is over** (a switch back to radius is then impossible, so no flip-flop can occur) home has room = `decideWait` at the plain `percent` (no `- 2`). Radius also needs `membership.status === "active"` and `currency === "USD"`, else unusable; a `periodEnd <= now` is unusable.

**Rules (mode != off, guard on)**
1. Current provider P is a primary, **over**, radius twin exists and radius has room: `switchTo radius`, record `home = P`. At any `turnIndex` (the guard is soft; going to radius is the safe direction).
2. P is a primary, over, and no radius twin / radius over / radius unknown: `wait` until P's end (today).
3. Current is radius with `home` set by the guard, mode `return`: home has room and `turnIndex == 0` -> `switchTo home`. Home has room but `turnIndex > 0` -> `run` (the next prompt's turn 0 switches). Home over and radius over -> `wait` until the earlier end. Home over, radius has room -> `run`. Home unknown -> `run` (stay on radius).
4. Current is radius, `home` set, mode `stay`: radius has room or is unknown -> `run`. Radius over: home has room and `turnIndex == 0` -> `switchTo home`; home has room and `turnIndex > 0` -> `run`; home over/unknown -> `wait` until the earlier end of the two (an unknown end counts as never).
5. Current is radius, no `home` (picked by hand or the marker is not valid): the guard only escapes an EXHAUSTED radius: radius over and a primary twin has room (same turn-0 rule) -> `switchTo` the first such primary; radius over and none has room -> `wait` until `periodEnd` (re-decided every slice, `/model` by hand releases it). Radius not over -> `run`; it never returns a hand-picked session while radius still has room.
6. `switchTo` is executed once per `turn_start` handler call; after it the handler returns and the turn runs (no second decision in the same handler, also not in the wait loop). A wait that the loop ends because the situation changed re-decides once; if the new outcome is a switch it is executed once and the handler returns.
7. `setModel` returns `false` or the target twin is missing: **always stay on the current model**; if that model is over, `wait` as today (rule 2 outcome); if it is radius and exhausted, `wait` until `periodEnd`; if it is a session on radius that was only asked to go home, `run`. Never throw, never loop.
8. `failover: off`: exactly today: no switch either way, and radius sessions are NOT guarded. `quotaGuard.on = false` overrides everything. A session left on radius when the owner turns the setting off stays there (documented).

### Usage input
- **New poll** `src/server/radiuspoll.ts` (pattern of `claudepoll.ts`): fixed URL, `redirect: "error"`, TLS verify, 10 s timeout, 64 KiB cap, honest `User-Agent`, bounded fetch helper shared with the other pollers. Reads one key file, config key `radiusKeyFile` (absolute path, unset = off, 0600, regular file, `O_NOFOLLOW`, only the key; **not** `auth.json`, which also holds other providers' keys; whitelist in `config.ts`, secret-path list in `configmerge.ts`). Every poll: `GET /v1/context` once (organization id + `actor.principal_id`, cached), then `GET .../billing/membership` and `GET .../billing/balance`. Cadence 5 min +10 % jitter, **60 s while radius is near the limit** (the `ollamaNear` pattern), 30 s floor, back-off like Claude (429/5xx exponential to 30 min; 401/403 pause escalation). The key is never logged, audited, pushed or put in an error message.
- **Reading rules:** the seat is the one whose `principal_id` equals `actor.principal_id` (exactly one, else unusable); its `tier` links to `tiers[].id` for `model_ids`; `allowance` > 0 and finite, `used` and `available` finite >= 0, `periodEnd` in `(now, now + 32 d]`, `tierModels` length capped (file limit 8 KiB). Anything else = unusable (unknown).
- **File:** sibling `radius-usage.json` next to `claudeUsageFile` (no new config key, precedent `ollama-usage.json`), `writePrivateFile` 0600. Content: `{checkedAt, periodEnd, allowance, used, overflow, available, tierModels}` only; strict parser in `src/shared/usage.ts`.
- **Installer, two places:** `deploy/quota-guard/install.sh` + `paths.ts` + `install.test.ts` (a fourth baked path) and `src/server/setup/sources.ts` `bakedFor("quota")` (+ its contract test; fix there that the ollama/radius paths derive from `dirname(claudeUsageFile)` like `install.sh:67` and `main.ts:129`, not the hardcoded `~/.cache` path). A new shared module the guard imports goes into all three file lists (`install.sh` `sources=`, the copy list near `install.sh:126`, `SOURCES.quota` in `sources.ts`). The guard registers through `pi.on` only: `install.sh`'s `load_check` calls `m.default({on})`, so any other pi API at load time (e.g. `registerEntryRenderer`, `appendEntry`) would abort the install; use them inside handlers.
- The owner reruns `install.sh` and restarts all pis (as for the guard).
- **Exporter fix:** `usage-export.ts` (about l.99-103) writes `claude-usage.json` for ANY response with `anthropic-ratelimit-unified-*` headers. A Claude model served by radius could overwrite the Claude reading with radius' upstream numbers. Add `if (ctx?.model?.provider !== "claude-bridge") return;` there (the spike also checks whether radius forwards such headers).

### Setting
- New `settings.json` key **`quotaFailover`**: `"off" | "return" | "stay"`, default `return`; `quotaGuard` (`{on, percent}`) stays exactly as it is (L1: its validator accepts exactly two keys, an old installed guard would fall back to the defaults, and the equal/audit code and web setters only know `on`/`percent`). A new PUT_TABLE key with its own validation, audit and web setter; the guard reads it with its own strict parser next to `parseGuardSettings`. The web UI settings panel gets a three-way choice under the guard percent (wording is the builder's call).
- The guard percent applies to all three providers; the Claude 7-day rule (`max(percent, 99)`) is unchanged.

### Guard extension
- `turn_start` handler: `decideRoute`, then act: `switchTo` = `ctx.modelRegistry.find(provider, modelId)` + `await pi.setModel(twin)`. Status line `Switched to Radius until <home end> (guard 97 %)` (`return`; no date for `stay`) / `Back on Claude`; **one notify per switch** with its own limiter (not the 10-minute wait limiter): a switch spends money, so the notify must not be dropped.
- **Home marker** (`pi.appendEntry("quota-guard-home", {provider, modelId})`, cleared by an entry `{cleared: true}`): rebuilt at `session_start` and `session_tree` from `ctx.sessionManager.getBranch()` (never the whole file: abandoned branches are other histories); the latest entry on the branch wins; valid only when the current provider is radius, `marker.modelId === ctx.model.id` and the marker's provider is a primary. The guard writes the cleared entry when it returns home, and when a `model_select` arrives whose model is not the guard's own expected target (compare `event.model` provider/id with the expected twin; no timing flag).
- The wait loop stays for the `wait` outcome and re-reads the decision after every wake (a `/model` by the owner mid-wait releases it, as today); rule 6 governs a switch from inside the loop.
- Thinking level: pi clamps it to the target model; the guard does not touch it.
- The extension stays network-free: it only reads files and calls pi APIs. `PiLike`/`GuardCtx` get `setModel`, `modelRegistry`, `model.id`, `sessionManager`, `appendEntry` (faked in `quota-guard.test.ts`); `PROVIDERS` gets an explicit `"Radius"` value (today every provider that is not Claude is read as Ollama).

### Web UI (phase 2)
- The usage view gets a Radius meter (`used / allowance`, reset on the billing date) and `pauseSummary` a radius line plus the failover mode.
- Audit events for the poll states (`ok`, `no_key`, `unauthorized`, `rate_limited`, `unavailable`), as for Claude.

## Approaches
- **A (chosen): extend the existing guard.** One decision point, readers and settings plumbing reused; cost: the strict `quotaGuard` validation grows by one key.
- B: separate failover extension. Rejected: duplicates the usage readers and could fight the guard over the same turn.
- C: the server sends `/model` into the pane. Rejected: fragile, only for managed panes, races with the user typing.
- Radius numbers: key-file poll (chosen) vs. error-driven only. The owner widened the existing key's scope so the poll works; errors-only stays unneeded for now.

## Risks the owner accepts
- Switching drops the provider-side prompt cache: the first radius turn re-sends the context uncached (more tokens, more dollars).
- A Claude session switched to radius loses any `claude-bridge` specifics for that time (the bridge is not used on radius).
- The widened radius key can read billing, and the server only uses GETs; whether the same key can also CHANGE the plan or turn overflow on is unknown (its scope is `gateway`, the org role `owner`). Prefer a least-privilege key if Radius offers one. Unsetting `radiusKeyFile` turns the poll off.
- **Cost of a team switch:** every twin session switches at its next turn on the same reading (up to 15 min old); the first radius turn is uncached (Opus cache write is 5 USD per million tokens, so a session with 800k tokens of context costs about 4 USD). The 5 USD floor covers about one such session; the 60 s near-limit poll narrows the window. With overflow off the loss is bounded by the prepaid plan.
- `pi.setModel()` timing at `turn_start` is unverified (spike first; fallback: switch in `before_agent_start`/`input` for the first turn, accept switching at the next turn otherwise).
- Radius quota is monthly, so with `stay` the session can remain on radius for weeks.

## Left to the builder
Exact module/file names, JSON field names of `radius-usage.json`, label wording, the shape of the persisted home entry, the settings-panel layout, tests (the guard test harness `quota-guard.test.ts`, `quotaguard.test.ts` rows for every branch above, a poller test with a fake HTTP server), docs (config reference, wiki, changelog) and the live check (switch one real session, verify via `ctx.model` and the Radius meter).

## Review notes
The builder check and an Opus review (4 P1, 8 P2, all doc edits) are folded into the Design above. Phasing: P1 = decision function, poller, file, setting, guard, installer, exporter fix, audit; P2 = web settings control and meter. Ownership per `PROTOCOL.md`. Live check owner step: put a 0600 copy of the Radius key in a file and set `radiusKeyFile`.

### Owner decisions (2026-12-12)
- **T1 (decided: yes):** switch TO radius only on a fresh (<= 15 min), parsed radius reading. No `radiusKeyFile` = the feature is inert and the guard waits as today. A session already on radius with an unreadable reading keeps running.
- **T2 (decided: same percent plus a USD floor):** radius is over when `allowance - used <= max(5, allowance * (100 - percent) / 100)` (and, with `plan_overflow_enabled`, the pay-as-you-go `available` is <= 0.05). No separate radius percent.
