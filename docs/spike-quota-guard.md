# Spike: facts for the pi "quota guard" extension (approach A)

Run 2026-12-06, pi 1.8.0, pi-claude-bridge 0.13.2, pi-ollama-cloud 0.13.1, Linux. Source reading plus throwaway runs only.
Method (the script has since been removed; see the git history): `scripts/spike-quota-guard.sh` runs one real pi as a throwaway: `--no-session`, `--no-builtin-tools`, `--offline`, an isolated `--agent-dir /tmp/qg-spike/agent` (so nothing of `~/.pi/agent` is loaded or written), `HERDR_*` unset, the Ollama key only through the child's environment, `ollama-cloud/glm-5.3-flash`. The scratch extension `scripts/spike-quota-guard.probe.ts` is loaded with `-e` only (never installed). It logs timestamps, event names, `ctx.model` ids, HTTP statuses and the numeric `anthropic-ratelimit-unified-*` values; no prompts, no keys, no other headers. The only tool is a probe-registered `ping` returning `pong` (it makes the second turn of a tool loop). One Claude call was made: `claude-bridge/claude-haiku-5-5`, prompt `Reply with the single word ok`, no tools. No quota was exhausted, no herdr session was touched (the herdr state facts in (4) come from reading `herdr-agent-state.ts` plus the earlier `spike-push-trace.md`).
Times are ms since the probe's start. Throwaway files in `/tmp/qg-spike` and the one Claude Code session file the bridge wrote for the temp cwd were deleted afterwards.

## Findings that change the design (read first)

1. **Wait in `turn_start`, not in `before_agent_start` and not in `before_provider_request`.** `turn_start` fires for every provider call of every provider (also the retries), `ctx.signal` is defined there (Esc/abort wakes the wait), and herdr already shows `working`. `before_provider_request` **never fires for claude-bridge** (the bridge does not use pi's HTTP transport; confirmed by one real haiku run and by `grep onPayload` = no hit). `before_agent_start` fires only once per prompt, has **no `ctx.signal`** (an abort cannot wake it; a 20 s wait ran the full 20 s after an abort), is not covered by the retry loop, and herdr still shows `idle`/`done` while it waits.
2. **The guard must re-read the model after every wake** (`ctx.model` at that moment), because a `/model` switch during the wait changes the model of the request that follows the wait (verified: the request after the wait went to the new model). A loop `check -> wait -> check again` is required anyway because quota data can change while waiting (a top-up, a reset).
3. **The Claude reading is only as fresh as the last Claude reply of any pi.** The numbers come from `after_provider_response`, which for claude-bridge fires after the request has started, so a guard in `turn_start` always sees the previous reading, and a fresh pi sees nothing until a file exists. The shared file `~/.cache/herdr-webui/claude-usage.json` (written by `deploy/pi-extension/usage-export.ts`, already auto-loaded in every pi through the symlink in `~/.pi/agent/extensions`) is therefore the guard's source. **Deadlock to avoid:** while the guard waits nobody makes a request, so the file never refreshes. Rule: a window whose `resetsAt` is in the past counts as reset (utilization 0), whatever the file says.
4. **`blocked` is the wrong waiting state.** herdr turns it into an immediate high-urgency push, the "Needs you" list entry, and `hub.ts:298` refuses prompts to a blocked agent (composer text "The agent is blocked. Answer in the terminal."). A waiting lead must stay `working` (what a `turn_start` wait gives for free) and show itself through `ctx.ui.setStatus`/`notify`.
5. **Today an exhausted quota ends the turn with an error and the agent goes `idle`/`done`**, which the web UI reads as "finished": there is no crash, no wait. The guard is the only thing that prevents that.
6. **Waits can last a week.** The 7d window resets up to 7 days away; a plain wait on it is a product decision (cap, ask the owner), not a technical limit. Nothing in pi or the bridge limits a wait (see (7)); the 200 s wait was measured, hours are by source only.
7. **The extension loads for all workers without `-e`** (the team scripts never pass `--no-extensions`, and `--tools` does not restrict extensions). Installing it once in `~/.pi/agent/extensions` is enough.
8. **Ollama numbers: do not let every pi call `/api/balance`.** Ollama allows about 10 requests/min per user across keys and devices (usage-meters spec); the server already polls (5 min, floor 1/min) and pi-ollama-cloud polls every 5 min per TUI pi. Recommended: the server writes the parsed reading to a file; the extension reads the file (see (5)).

## (1) Is an async handler awaited, and which hook to wait in

Observed (ms; a handler that sleeps 5000 ms, 2-turn tool loop on ollama-cloud, baseline without sleep: first request about 40 ms after `turn_start`, reply headers about 0.7 s later):

| hook sleeping 5 s | what happens next |
|---|---|
| `before_agent_start` | exit at 5022, `agent_start` 5024, `turn_start` 5024, `before_provider_request` 5039, response 5584. Fires **once per prompt**, not per turn: turn 1 had no delay. |
| `turn_start` | wait at 25 -> 5025, `before_provider_request` 5039, response 5584; **turn 1 waited again** (5660 -> 10662, request 10665, response 11193). Fires every turn. |
| `before_provider_request` | wait at 41 -> 5042, response 5712; turn 1 again (5775 -> 10777, response 11434). Fires every turn **for providers that use pi's transport only** (not claude-bridge). |

All three are awaited: the model request starts only after the handler resolves (`_emitExtensionEvent` does `await runner.emit(turn_start)`).
Every retry after a failed response runs `agent_start`, `turn_start` and `before_provider_request` again but **not** `before_agent_start` (401 run: 4 rounds at 28, 2231, 6355, 14505).

Cancel paths (RPC mode, which drives the same `session.abort()` as Esc in the TUI):

| situation | observed |
|---|---|
| abort during a `turn_start` wait | `ctx.signal` aborts at once, the handler wakes (about 2.7 s after the command), run ends: `agent_end` (aborted) and `agent_settled` within 6 ms, **no provider request**. |
| abort during a `before_provider_request` wait | same, wakes by signal, no request. |
| abort during a `before_agent_start` wait | `ctx.signal` is **undefined** there; the handler slept the full 20 s; afterwards `agent_start` saw the abort and the run ended without a request. Esc cannot interrupt this wait. |
| `steer` (new input) during a `turn_start` wait | the wait is **not** interrupted; the queued message joins the run after the wait. A new prompt waits behind the guard too. |
| SIGTERM during a `turn_start` wait | `ctx.signal` aborts (wake at 2.7 s), exit code 143. SIGINT: process ends at once, exit 130. A pending timer does not keep pi alive. TUI `/quit` was not tested. |

Decision: wait in **`turn_start`**; sleep with a timer plus `ctx.signal.addEventListener("abort", ...)`; after a wake or an abort return at once. Optionally also check in `before_agent_start` without waiting (only to show a notice).

## (2) What `ctx` says about the model

Observed: `ctx.model` is `{provider, id}` in every hook, e.g. `ollama-cloud/glm-5.3-flash` and `claude-bridge/claude-haiku-5-5`. Provider ids to map: `claude-bridge` -> Claude windows, `ollama-cloud` -> Ollama; anything else -> no wait (fail open).
Model switch: `set_model` (same path as `/model` and Ctrl+P) during a `turn_start` wait fired `model_select` at once (2202) and `ctx.model` showed the new model in every later hook; the request after the wait had `payload.model = deepseek-v4.1-flash` (the new one), not the model at `turn_start` entry. Decision: read `ctx.model` fresh after every wake. `model_select` does not fire for a restored session: read `ctx.model` in `session_start` if the guard keeps state.
Also available in the hooks: `ctx.mode` (`tui`, `rpc`, `json`, `print`), `ctx.hasUI`, `ctx.isIdle()` (false from `before_agent_start` on), `ctx.modelRegistry.getApiKeyForProvider("ollama-cloud")` (the in-memory key pi-ollama-cloud itself uses).

## (3) Rate-limit and quota errors: what pi, the bridge and Ollama do

Code read: pi `agent-session.js` (`_prepareRetry`, `_isRetryableError`), pi-ai `utils/retry.js`, bridge `index.ts` (`describeRateLimitFailure`, `consumeQuery`) and `rate-limit.ts`.

- **pi retry policy** (settings defaults, `~/.pi/agent/settings.json` has no `retry` override): 3 agent-level retries, delay `2000 * 2^(n-1)` capped at 60 s. Measured on a 401 whose body contains `"type":"api_error"` (retryable by pattern): retries after 2.1 s, 4.1 s, 8.1 s, then final `agent_end` and `agent_settled` (about 14.6 s in all), `auto_retry_start` events visible, no crash, process exits normally. Provider-level retries are 0 (`retry.provider.maxRetries`). The backoff sleep is abortable.
- **Classifier** (`isRetryableAssistantError`, run on synthetic messages): non-retryable patterns win (`quota exceeded`, `billing`, `insufficient_quota`, ...), then retryable ones (`rate.?limit`, `429`, `too many requests`, `api_error`, 5xx, timeouts).

| error text | retried? |
|---|---|
| bridge: `Claude quota exceeded - rate limit (five_hour) - resets ...: ...` (a `rejected` event preceded the failure) | **no**, ends at once |
| bridge: bare Claude Code text `You're out of extra usage - resets 6:30pm` (no preceding `rejected`) | **no** (matches nothing), ends at once |
| Claude Code API text containing `429` / `rate_limit_error` | yes, 3 retries 2/4/8 s, then ends |
| Ollama 429, either the documented monthly text ("have reached your monthly usage limit ...", third-party page, not verified here) or `rate limit exceeded` (old plans) | yes, 3 retries 2/4/8 s (about 14 s), then ends |

- **After the final error**: the error is shown, `agent_end` -> `agent_settled`, agent idle, pi alive. herdr reports `idle`/`done` (a "finished" for the web UI alerting). A new prompt starts a normal run. Not a crash.
- `after_provider_response` also fires for error responses of pi-transport providers (401 seen with status only), so the guard can learn "429 just happened" from `event.status === 429` and `retry-after` and wait at the retry's `turn_start` 2 s later. For claude-bridge there is never a 429 there (see below).
- **Claude unified header set** (observed from the real haiku call: always a synthetic `status: 200`; rate-limit info arrives in headers `anthropic-ratelimit-unified-*`, built by `rate-limit.ts`):
  `status` (`allowed` | `allowed_warning` | `rejected`; observed `allowed`), `reset` (epoch seconds of the representative window), `representative-claim` (`five_hour` | `seven_day` | `seven_day_overage_included` | `overage`; observed `five_hour`), `overage-status` (observed `rejected`: Extra Usage is not available on this account), `overage-reset` (only when present), and per window `5h-`, `7d-`, `7d_oi-`, `overage-` + `utilization` (a **fraction 0..1**, observed 0.22 and 0.39) and `-reset` (epoch seconds). The bridge's own warnings use `allowed_warning` plus `surpassedThreshold`, which is **not** exposed as a header; `isUsingOverage` and `overageInUse` are not exposed either.
- **What says "this window is exhausted until resetsAt"**: `status == "rejected"` together with `overage-status != "allowed"`; the end is `reset` (the representative window's), or the `-reset` of the window whose `-utilization >= 1`. Caveat from `rate-limit.ts`: "a `rejected` status can still be served from overage", so `rejected` + `overage-status: allowed` means requests still work (and bill Extra Usage); the guard should not wait then. `status` and the 5h/7d windows are already in the file; **`overage-status` and `representative-claim` are not written** by `usage-export.ts` and would have to be added (small change, numbers/words only). The guard should mostly act preventively on `utilization >= threshold` of `5h`/`7d` (the reading before the rejection) rather than on `rejected`.
- Unverified: whether a single `rate_limit_event` can carry only one window (then the file would drop the other until the next event); the file in use showed both.

## (4) herdr agent state while a hook sleeps; visible state; `blocked`

`herdr-agent-state.ts` (TUI mode only, needs `HERDR_ENV`, socket, pane): `agent_start` -> `working`; `agent_settled` (idle) -> `idle`; the event `herdr:blocked` -> `blocked` while its counter > 0. Measured order: `before_agent_start` (21) -> `agent_start` (5024 after a 5 s wait).

| wait in | herdr shows |
|---|---|
| `before_agent_start` | the previous state (**`idle`/`done`**, although pi is busy: `ctx.isIdle()` is false) |
| `turn_start` / `before_provider_request` | **`working`** (since `agent_start` already fired) |

Visible state: `ctx.ui.setStatus(key, text)` works in the TUI and in RPC (the probe's calls arrived as `extension_ui_request` `setStatus` events, `null` text clears it); `ctx.ui.notify(msg, level)` likewise; `ctx.hasUI` is false in print/json mode (guard must not call dialogs there). The bridge uses `notify(..., "warning")` itself for its quota messages.
`blocked`: `pi.events.emit("herdr:blocked", { active: true, label })` makes herdr report `blocked` (stub-verified in `spike-push-trace.md`: event `blocked`, snapshot `blocked`); `{active:false}` clears it; ignored unless pi runs in TUI mode under herdr. What the web UI then does: notifier `schedule(..., "blocked")` with the 3 s debounce (immediate class), a push with urgency `high`, the pane in "Needs you", and the composer/prompt path refuses input (`hub.ts:298`, `code: "blocked"`). A waiting **lead** would thus page the owner immediately and be unreachable by quick replies; a waiting **worker** is not alerted (only lead panes alert) but `blocked` workers are not counted as working.
With `working`: no alert for a waiting lead (alerts need a `working -> done/idle` transition), and the "team quiet" pass of the notifier keeps suppressing the lead's "finished" alert while any waiting worker shows `working`. Decision: do **not** emit `herdr:blocked`; use `working` plus a status line such as `quota guard: waiting until 15:30 (Claude 5h 97 %)` and one `notify` when the wait starts and one when it ends.

## (5) How the extension gets the Ollama numbers

Facts: `GET https://ollama.com/api/balance` with the key. Shapes: credits plan `included.{balance_usd, allowance_usd, period.{from,until}}` + `purchased.balance_usd`; legacy plan `included.{session,weekly}.{remaining_percent, resets_at}`. Ollama's limit is about 10 requests/min per user; 429 + `Retry-After`. The app server (`src/server/usage.ts`) polls every 5 min (floor 1/min, key from `ollamaKeyFile`, strict parse `parseOllamaBalance`) and holds the result **in memory only**; pi-ollama-cloud polls every 5 min per TUI pi (only while the active model is ollama-cloud) with `ctx.modelRegistry.getApiKeyForProvider("ollama-cloud")`.

| option | for | against |
|---|---|---|
| A. extension calls `/api/balance` itself with the key from `ctx.modelRegistry` | no dependency on the server; no extra file; no key file read (the key is already in pi's memory) | every waiting/checking pi hits the shared limit (9 agents x 1/min = the whole budget); needs its own parser, TLS-refusal and redirect hygiene (the server already has them); one more place that handles the key |
| **B. server writes `~/.cache/herdr-webui/ollama-usage.json` (0600, atomic, numbers only: `checkedAt` ms, plan, remaining %/USD, reset ISO), extension reads it** | symmetric to `claude-usage.json`; one poller, limit never exceeded; the extension never sees the key and needs no network; the strict parser is reused | needs the server running (fail open: no/old file -> no wait); top-up latency = server poll (5 min) unless the server polls faster while a window is low |

Decision: **B**, plus a server-side change: poll every 60 s (the existing floor) while `Ollama is below the threshold`, otherwise 5 min. Guard rule: Ollama exhausted = credits `included.balance_usd + purchased.balance_usd <= 0`, or a legacy window `remaining_percent <= (100 - threshold)`; wait until `period.until` / `resets_at`, **but re-read the file every 30-60 s during the wait and stop waiting as soon as it shows balance above the threshold** (a top-up lifts the balance at once; waiting until `until` would idle for days). A file older than ~15 min counts as unknown -> do not wait. Unverified: whether Ollama spends included credits before purchased ones when both exist (third-party page says included first, then purchased).

## (6) Does an extension in `~/.pi/agent/extensions` load for workers

Observed: a run **with** `--tools read,grep,find,ls,edit,write,bash` and without `--no-extensions` loaded the auto-discovered `<agent-dir>/extensions/auto.ts` (1 `AUTO-EXTENSION-LOADED` line); the baseline with `--no-extensions` loaded none. `--tools` restricts tools only. `ht_start_agent` (`herdr-team-lib.sh:503`) starts workers with `--model --thinking --name --append-system-prompt x2 [--tools]` and the lead with `--name --model --thinking --append-system-prompt`: **no `--no-extensions`**, so every worker and the lead already load `~/.pi/agent/extensions/*` (`herdr-agent-state.ts` and `usage-export.ts` are the proof in practice). The note "pi --no-extensions -e pi-ollama-cloud" in memory `Home/core/herdr-dev.md` describes the older herdr-dev launcher, not the current team scripts. Decision: install once as `~/.pi/agent/extensions/quota-guard.ts` (symlink to the repo file, like `usage-export.ts`); explicit `-e <path>` paths also work with `--no-extensions`, so any future launcher that disables discovery needs `-e`.

## (7) Timer limits for a long wait

Observed: a `turn_start` wait of **201 s** (turn 1 of the tool loop) ended normally, the next request returned HTTP 200 (`before_provider_request` 201368, response 201935).
Source: no timeout wraps extension handlers (`extensions/runner.js` has none), `pi-agent-core` has none, `grep -i timeout` over the bridge's `index.ts`, `mcp-server.ts`, `query-process.ts`, `cc-child.ts`, `config.ts` finds only a 120 s default for pi's own `bash` tool calls. `httpIdleTimeoutMs` (default 300 s) and `retry.provider.timeoutMs` apply to an open HTTP request, not to a hook that runs before it. The wait is not a provider request, so no keepalive is needed.
**Not verified (cannot be without hours or more Claude calls):** (a) a wait of hours while a bridge Claude Code query is parked between two turns of a tool loop (the bridge keeps the subprocess and its pending MCP `tools/call` open; Claude Code's own tool-call timeout is unknown here: recommend one live check with a 6 min `turn_start` wait on turn 1 and a haiku `ping` tool loop before relying on it, or wait only at turn 0 for Claude, i.e. when no query is parked); (b) the Anthropic prompt cache (5 min TTL) is cold after a long wait: costs more input tokens on the next turn, no failure; (c) pi's idle cache warmer is armed from `agent_settled` (`agent-session.js:756`), so it should send nothing during a wait inside a run; not observed.

## Decision

- One extension `quota-guard.ts`, `pi.on("turn_start", async (e, ctx) => { loop { model = ctx.model; reading = read file for model.provider; if not exhausted/over threshold -> return; show status once; sleep min(until reset, 30-60 s) with ctx.signal; if aborted -> return } })`. Fail open on anything unknown (no file, stale, other provider, parse error, `ctx.signal` already aborted).
- Claude source: `claude-usage.json`, extended by `overageStatus` and `representativeClaim`; window past `resetsAt` = reset. Ollama source: new server-written `ollama-usage.json` (option B).
- Status `working` + `setStatus`/`notify`; never `herdr:blocked`.
- Product decisions left for the lead/owner: the threshold(s), whether a 7d wait is allowed or capped, whether the wait on `rejected` with Extra Usage allowed should proceed, and the one live check in (7a).
