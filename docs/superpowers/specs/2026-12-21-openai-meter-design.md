# OpenAI subscription meter and provider logos (design)

Status: built (the section "After the review" below overrides anything above it).

## Intent
Someone whose pi uses OpenAI through the ChatGPT login (`openai-codex`) sees its 5-hour / weekly limit in the same places as Claude, Ollama and Radius: status-bar chip, Settings > Usage row, Usage page. OpenAI and Radius get real marks (today a letter badge) wherever marks already show (chips, Usage page, model chip on cards).

## Non-goals
- The OpenAI API key's spend (needs an admin-level key; not asked for). No budget estimate (a subscription costs $0 in pi's records).
- No quota guard, alert or failover input from OpenAI (those keep reading the legacy Claude/Ollama/Radius readings).
- No token refresh (pi does it), no write to `auth.json`, no new dependency, no network fetch for logos at run time.

## Anti-goals
- The token must never reach a log, an audit line, a file, a wire frame or a test snapshot. The Radius/Ollama keys that share the same `auth.json` must never be read into anything that outlives the parse.

## Approach (one sensible way; the others do not fit)
Same pattern as the Claude and Radius meters: a new OPTIONAL `openai` reading in the same `usage` push (additive: an old tab ignores it), a server poller writing `openai-usage.json` next to the other usage files (no new state dir), a pure client adapter in `web/src/meteradapters.ts`; chip, Settings row and Usage page come from the existing provider-neutral `Meter` model.
Rejected: a budget estimate (cost is $0 on a subscription: no windows), rate-limit headers via the usage-export extension (current Codex sends none on its websocket transport), a generic `meters` array on the push (more wire for no gain now).

## The source
`GET https://chatgpt.com/backend-api/wham/usage` with `Authorization: Bearer <access>` and `ChatGPT-Account-Id: <accountId>`. Undocumented internal API (used by the Codex CLI; may change without notice): the meter must degrade to a text chip, never break the feed. Response used: `rate_limit.primary_window` / `secondary_window` each `{used_percent, limit_window_seconds, reset_at}` (unix seconds; `used_percent` may exceed 100 or be null: clamp / skip). A window is identified by `limit_window_seconds` (18000 = 5-hour, 604800 = week, anything else = labelled by its length), NEVER by its slot: a Team plan has only the weekly one in `primary_window`. Ignored: `additional_rate_limits`, `code_review_rate_limit`, `credits`, `plan_type` beyond one short note.
Caveat in the reference: a weekly `reset_at` is not a fixed schedule (it slides while usage is 0). So only the 5-hour window gets pace and tick; the weekly row shows its percentage and the reset time as reported, no tick.

## The token
New optional config key `openaiAuthFile` (path to pi's `auth.json`; no default: without it nothing is polled and no chip shows, like `claudeCredentialsFile`). New module `src/server/openaicreds.ts` modelled on `claudecreds.ts`: `readPrivateFile` (O_NOFOLLOW, own uid, exact mode 0600, 64 KiB cap), JSON parse, take ONLY `["openai-codex"]` with `type === "oauth"`, `access` (string, printable ASCII, <= 4096) and `accountId` (string, charset-checked), `expires` (ms; refuse within 60 s of expiry -> state `token_expired`); the parsed object is dropped at once (the other providers' keys are never copied). Failure results are fixed words, never content. The token is sent only to `chatgpt.com` over https, host hard-coded, redirects refused, short timeout, response size cap.

## Poller and file
`src/server/openaipoll.ts` modelled on `claudepoll.ts`: 60 s while a window is near a threshold, else 5 min; back-off on 429/5xx; re-poll early when `auth.json` changes (lstat signature, as `credentialsSignature`) after `token_expired`/`no_credentials`. States: `ok | no_credentials | token_expired | unauthorized | rate_limited | unavailable`. File `openai-usage.json` (0600, same writer helper as Claude/Radius): `{checkedAt, windows: [{seconds, usedPercent, resetsAt}], state}` with a strict parser `parseOpenAiUsageFile` (untrusted on read-back, like the others).

## Wire and client
`Usage` gains `openai?: OpenAiUsage` (`isUsage` unchanged: the field is optional). Client adapter `openAiMeters(u, now)` -> `Meter` with `id "openai"`, `providers ["openai-codex", "openai"]`, `title "OpenAI"`, `source "api"`, windows `5h` ("5-hour", `windowSec 18000`) and/or `7d` ("Week", no `windowSec`), chip label `openai 5h` (first known window), same error texts as the others ("openai login expired", "openai busy"...). Chip order: after Claude, before overflow providers; the existing `+N` overflow guard applies.

## Logos
`web/src/ui/providermark.ts`: `MarkKey` gains `openai` and `radius`; `KEYS` maps `openai-codex`, `openai`, `codex` -> openai and `radius` -> radius. OpenAI = the public CC0 simple-icons path data, fixed inline (copied once at build time of this change, no run-time fetch). Radius = our OWN redraw of the four pieces of the mark on radius.earendil.com (left vertical bar, top bar, teal quarter-arc, gold diagonal on a 560 grid), one colour (`currentColor`) like the other marks so it follows the palette; not a copy of their file. No colour literals, no style attributes. A mark is decorative; the provider name stays as text.

## Work split and verification
Kit: `openaicreds.ts`, `openaipoll.ts`, `usage.ts` types/parsers, main wiring, config key (+ tests, mutation checks). Ada: adapter, `providermark` keys and SVG, Settings/Usage rows, pictures. Pip: e2e that rewrites the usage frame (lc52 pattern) for chip, Settings row, Usage page, error states, marks. Sable: security review of token handling before any release. Docs: wiki Usage page + known limits (undocumented API, no token refresh, weekly reset not a schedule, Team plan single window).

## Left to the builder
Exact label texts, poll cadence constants (follow `claudepoll.ts`), SVG geometry details, test names.

## After the review (owner approved all recommendations and accepted the risk of the undocumented endpoint)
Owner decisions: (a) the written rule "the server never reads `auth.json`" is AMENDED: the server may read the `openai-codex` entry ONLY (canary test, docs updated: `.herdr-team/global-constraints.md` line 16, `docs/wiki/Security-model.md`, `deploy/README.md`, `docs/live-provider-failover.md`, header of `radiuskey.ts`); (b) title "OpenAI", shown only when configured; (c) model chips on cards are NOT part of this change (a later task: cards need each pane's real provider id); (d) Radius mark in ONE colour (`currentColor`); (e) reading kept in memory only, no `openai-usage.json`; (f) honest user agent (names this app, not Codex), the undocumented ChatGPT endpoint with the owner's token from a third-party app is accepted.
Changes taken from the review (these replace the matching text above):
- **Wire contract (pinned in the plan):** `usage.openai?: {state:"unconfigured"} | {state:"ok"|"stale", checkedAt(ms), windows:[{seconds, usedPercent, resetsAt(ms)}], plan?}` plus a separate `usage.openaiPoll?: {state:"ok"|"no_credentials"|"token_expired"|"unauthorized"|"rate_limited"|"unavailable", checkedAt}` (as `radiusPoll`). A failed poll never replaces the last good windows. `token_expired` shows as a stale reading with a note ("login expired: use pi with openai-codex to renew") or no chip when there is no reading; 401 -> unauthorized; 429 -> rate_limited; 403 and everything else -> unavailable with back-off. The Meter model is not changed.
- `payloadOf`, `maybePush` and `get()` in `src/server/usageservice` (`usage.ts:66-73,:89,:383`) list `openai` explicitly; a test pins it. A reading older than a stale limit (RADIUS_STALE_MS pattern) becomes "stale" on the server.
- **Provider id:** `providers: ["openai-codex"]` only (pi's `openai` is another sign-in); only that auth entry is read.
- **Adapter order:** APPENDED at index 3 and only when `u.openai !== undefined` (tests pin indexes 0..2); no "Not set up" card for users who never configured it.
- **Poll:** every 5 minutes with jitter and back-off, modelled on `radiuspoll.ts` (no threshold cadence, no reset-retry machinery). Both windows use `fits()` for pace and tick.
- **Config surface:** `openaiAuthFile` in `config.ts` (whitelist :33, absolute path :127), `containers.ts:231`, `containerpaths.ts` rule "no read-only source may BE or CONTAIN the file itself" (do NOT protect the file's directory: `~/.pi/agent/install` is mounted inside it), backup `collect.ts` neverKeys, `restore.ts` refused targets, configmerge secret-path list.
- **Token rules (binding):** TLS refusal before the secret is read; no catch binds an error; log fields limited to state/status/reason; the url is a test seam, never a config key; redirects refused; size cap and timeout; `accountId` charset `/^[A-Za-z0-9_-]{1,128}$/`; `plan_type` charset-capped at 32; file cap 256 KiB; a partial or unparsable read while pi rewrites the file keeps the last reading; O_NOFOLLOW means a symlinked `auth.json` is refused (document it); canary test with fake `radius`, `ollama-cloud`, `openai` and the `refresh` value that must appear nowhere (logs, frames, files, errors, test output).
- **Window edge cases:** `used_percent` null/NaN/negative -> skip the window; over 100 -> clamp, crit; duplicate length -> keep the first; unknown length -> labelled, no tick; both windows null -> ok with no windows; `limit_reached` or `allowed:false` -> crit with note "limit reached"; `reset_at` in the past -> 0% reset like Claude's.
- **Marks:** `providermark.test.ts` lines 15, 33, 36, 43-47 and `ProviderMark.tsx:8-11` change; the Radius mark is FILLED path data on the 24 grid (shapes, not strokes), the length check is loosened for that mark only. The render sites to check: `UsageChips.tsx:57`, `UsagePage.tsx:25`, `room/UsageStrip.tsx:30`.
- **Live call result (lead, 2026-12-21, read-only, status and field names only):** HTTP 200 with the honest user agent, JSON, ~1.2 KB. `rate_limit.primary_window` = 18000 s (5-hour), `secondary_window` = 604800 s (week) on a Plus plan; each `{used_percent:int, limit_window_seconds:int, reset_after_seconds:int, reset_at:int(unix s)}`; `allowed`/`limit_reached` bools; `code_review_rate_limit` and `additional_rate_limits` null; extra keys not in the public notes: `model_usage`, `credits.approx_*` arrays, `rate_limit_reset_credits`. The parser must ignore unknown keys. Fixture values in tests are made up.
- Build order: shared types + strict parser + fixtures; `openaicreds.ts` with canary tests; `openaipoll.ts` with a fake fetch; usage wiring + config surface; adapter + marks; e2e frame rewrite (chips, Usage page, Team Room strip); secrev review; docs; live check.

