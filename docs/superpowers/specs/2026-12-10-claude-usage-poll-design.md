# Claude usage poll (fresh quota readings without a reply)

Status: implemented. Reviewed for security, design fit and completeness before the build.

## Intent
The Claude numbers (UI meters, quota guard) come only from rate-limit headers that the `usage-export` pi extension writes after a Claude reply. Between replies nothing refreshes them: after a 5h reset the file kept 90% for 10+ minutes (lc36 only made the UI show "0% · reset" once `resetsAt` has passed), and a host without recent replies has no reading at all. Claude Code's own `/usage` reads an undocumented endpoint that returns the same windows without a prompt, so without spending quota. The server polls it and writes the result into the file the guard and the UI already read.

## Verified facts (2026-12-10, one read-only call by the lead)
- `GET https://api.anthropic.com/api/oauth/usage`, headers `Authorization: Bearer <accessToken>`, `anthropic-beta: oauth-2025-04-20`. HTTP 200, `content-type: application/json`, no `retry-after`.
- Body (only what we use): `five_hour` and `seven_day`, each `{utilization: <percent 0..100, integer>, utilization_precise: <percent, float>, resets_at: "<ISO 8601 with microseconds and +00:00>"}`; many other keys are `null` (ignored). It matched the header-fed file (9.8 % vs 0.098).
- **Not verified:** the shape of an idle window right after a reset (probably `utilization: 0` with `resets_at: null`, or the whole window `null`). The design accepts all of these (see Parse) and the first real reset is the check.
- Token source `~/.claude/.credentials.json`, mode 0600, `claudeAiOauth.{accessToken, refreshToken, expiresAt (epoch ms), ...}`; Claude Code refreshes the token itself.
- The endpoint is **undocumented**: shape, limits and availability can change without notice. Third-party tools report 429s when it is polled hard.

## Goals
1. While the service runs and the token is valid, a reading of both windows at most 6 min old (5 min cadence, +10 % jitter, plus the fetch), with no prompt and no quota spent.
2. A reading right after a window resets: a poll at `resetsAt` + 5 s, retried at +35 s and +65 s (each at least 30 s after the previous try, the floor) if the window is still missing or unchanged in the answer; three tries, then no more for that reset. A pre-reset answer is never written as a fresh reading.
3. Fail open and quiet: no credentials, expired token, 401/403/429/5xx, bad body, network down = no change to the file; the header-fed path keeps working exactly as today.

## Non-goals / anti-goals
- **Never refresh the OAuth token** (it rotates the refresh token and could log Claude Code out). Never write to `~/.claude`.
- Never log, audit, push, send to the browser or write the token anywhere; never put it in an error message.
- No change to the guard's decision logic or the container sessions. The extension changes only by importing the moved `mergeWindows` (below).
- Not in this change: the 30 s UI tick and device-clock skew from the idea's open list (separate follow-up).
- No new numbers beyond the 5h and 7d windows (per-model windows, extra usage, spend are ignored). No faster "near the threshold" cadence: pi's own calls already write headers, so polling faster only adds value for Claude use outside pi.

## Design
New server module `src/server/claudepoll.ts`, wired next to the Ollama poller in `src/server/usage.ts` with its own state (own `inFlight`, own `nextAllowedAt`, own back-off; nothing shared with the Ollama poller).

- **Config** (like `ollamaKeyFile`): `claudeCredentialsFile` (absolute path, **unset = off**; typically `~/.claude/.credentials.json`). Registered in the config key list, the config reference doc and the wiki. The file it writes is the existing `claudeUsageFile` key (the poller's option is called `claudeFile`).
- **Shared merge** (architect): move `mergeWindows` from `deploy/pi-extension/usage-export.ts` into `src/shared/usage.ts`; the extension and the server both use it (the server must not import from `deploy/`). It keeps a window the new reading lacks only while its reset is in `(now, now + cap]` and its `readAt` belongs to the window; a kept window keeps its own `readAt` (the file's `updatedAt` when it had none). This is what stops a stale 90% from looking fresh.
- **Reading the token** (every poll, the secret is not cached beyond the request): the existing `readPrivateFile` with `requireUid` and `requireMode: 0o600` (Claude Code writes 0600; it has no mask check, so exact 0600 is the rule; a file with any other mode is refused), `O_NOFOLLOW`, `O_NONBLOCK` (a FIFO must not hang the tick), regular file, size <= 64 KiB; drop the parsed object right away. Take only `claudeAiOauth.accessToken` (string, bounded length, printable ASCII) and `expiresAt` (ms; s if < 1e11). Expired or within 60 s of expiry = no network call (state `token_expired`).
- **Request**: HTTPS to the fixed URL only (the URL is a test-only factory option like `ollamaBaseUrl`, **never a config key**), `redirect: "error"` (a redirect = `unavailable`), TLS verification on and the token never sent when `NODE_TLS_REJECT_UNAUTHORIZED === "0"` (the same refusal `fetchOllama` has), 10 s timeout, response cap 64 KiB, an honest fixed `User-Agent` (never pretend to be Claude Code), the token only in the `Authorization` header. There is no shared fetch helper today (`fetchOllama` does it inline): extract one small bounded-fetch helper (timeout, `redirect: "error"`, size cap) used by both pollers, so the hygiene is not copied.
- **Parse** (`src/shared`, strict like `parseOllamaBalance`, one function that is unit-tested alone):
  - per window `five_hour` -> `5h`, `seven_day` -> `7d`: `utilization_precise` else `utilization` (percent) -> fraction clamped 0..1;
  - `resets_at` (ISO 8601 with offset) -> epoch seconds, accepted when in `(now, now + cap of that window]` (`CAP_MS`, `WINDOW_MS` from `quotaguard.ts`); **a `null` or absent `resets_at` keeps the window with its utilization and no `resetsAt`** (`ClaudeWindow.resetsAt` is optional, the guard already skips such windows); **a present `resets_at` that is in the past, unparsable or beyond the cap makes the window absent**, so a stale pre-reset reading is never written as fresh (the shared merge then drops the old window because its reset has passed);
  - a window that is `null`, absent or has no usable utilization is absent from the reading: the file's old window for it is kept or dropped by the shared `mergeWindows` rules;
  - both windows absent = failed poll (state `unavailable`).
- **Write**: read `claude-usage.json` **after the fetch returns, right before the write** (never before the up-to-10 s fetch, or a newer extension write is clobbered); fresh windows get `readAt = now`; merge with the shared `mergeWindows`; carry `status`, `overageStatus`, `statusResetsAt` over only while `statusResetsAt > now` (the poll has no status words; a finished "rejected" must not get a fresh `updatedAt`); `updatedAt = now`; write atomically with `writePrivateFile` (0600, rename). Its temp name (`.claude-usage.json.<hex>.tmp`) must stay different from the extension's (`.claude-usage.<hex>.tmp`) so neither unlinks the other's in-flight temp (pinned by a test).
  - File **missing or unparsable**: write a fresh file (windows only). File **a symlink, not a regular file, foreign-owned or oversize**: skip the write, state `unavailable` (`writePrivateFile` refuses these anyway).
  - After a successful write the poller calls a callback that runs the server's Claude file check (`safeCheckClaude`) at once, so the UI does not wait for the 10 s mtime poll. It must NOT call `poke()` (that also triggers an Ollama fetch).
- **Cadence** (the endpoint is known to 429, so gentle): the first poll 5 to 30 s after the first tick and not before the freshest `readAt` in the usage file + 5 min (a restart loop cannot hammer the endpoint); then every 5 min with +-10 % jitter; plus the reset poll for each known `resetsAt` (+5 s, retries +35 s and +65 s, at most 3 tries per reset; a finished reset is not retried again). Every poll, including a reset poll, obeys the same limits: one request in flight at most, never faster than 1 per 30 s, and a running back-off wins over a reset poll (it fires when the back-off ends). The gap after an attempt is the larger of the cadence and the back-off, so a back-off under 5 min only delays reset polls. `poke()` and browser subscriptions never trigger a Claude poll.
- **Errors**: 429, 5xx and any other 4xx (a removed or changed endpoint) -> exponential back-off 1, 2, 4 ... capped at 30 min (a numeric `Retry-After` is honoured, capped like `RETRY_AFTER_CAP_S`). 401/403 -> pause, state `unauthorized`: 30 min, then 2 h, then 6 h on consecutive 401/403 (a successful poll, i.e. a 200 whose reading was written, resets the escalation and the back-off); the pause ends early when the credentials file changes, at most ONCE until the next successful poll (the allowance is not renewed by a new 401/403, or a flapping credentials file would turn a persistent 401/403 into a request every 30 s) (size or mtime, a local `stat` on each tick: Claude Code renewed the token). `token_expired` and `no_credentials` are re-checked at the regular 5 min cadence and at once when the credentials file changes (a local read, no network); the first poll then goes out within the 30 s floor. Back-off state lives in memory and is lost on restart (accepted: the random start delay and the 30 s floor bound a restart loop).
- **Logging**: catch blocks log fixed reasons and HTTP status codes only, never the error object, its cause, the body or headers. A repeated identical failure (same reason or status as the previous failed attempt) is logged once, not on every attempt.
- **Visibility**: a small non-secret state (`ok`, `no_credentials`, `token_expired`, `unauthorized`, `rate_limited`, `unavailable`, plus `checkedAt`) goes to the audit log and to the usage payload as a new optional field, so the owner can see why numbers are old. `checkedAt` is left out of `payloadOf`'s change test (as for Ollama), or every poll would push to every client. Showing the state in the existing usage tooltip is the builder's call.
- **Containers**: add the `claudeCredentialsFile` path itself to the forbidden-mount list (`containers.ts` matches by containment both ways; `containerpaths.ts` may already cover `~/.claude`: check); test rows for `~` and `~/.claude`.

## Approaches considered
- A (chosen): server polls the OAuth usage endpoint, writes the shared file. Fresh numbers at any time; needs a read-only look at the credentials and accepts the endpoint's risk.
- B: no new credentials, only fix edge cases of the header path. Safe but readings still age while every agent is idle.
- A': extension polls from each pi. Rejected: up to 9 pollers share one endpoint and one token read path; the server is the single poller, as for Ollama.
- Separate server-owned file next to the shared one: rejected (architect): the guard and the UI would have to read and merge two files, against "no guard change". One shared file with one shared `mergeWindows` costs at most one lost update per race.

## Risks the owner accepts with A
- The endpoint can disappear, change or throttle; the fallback is the header path, and unsetting `claudeCredentialsFile` turns the poll off.
- Using the subscription token outside Claude Code for a read-only usage call may not be what Anthropic intends; no write and no model call is made.
- **Idle host:** Claude Code renews the token only while it runs. On a host where no Claude Code process has run for hours the token expires and the poll stops (state `token_expired`, the header path still works). The "fresh while idle" goal is therefore only met while the token is valid, typically while agents are or were recently active.
- The service now reads one more secret file (same host user, 0600). The Ollama key file is the precedent.

## Left to the builder
File and function names, the exact constants inside the limits above, the unit-test shape (fake fetch, fake clock, fake credentials file in a temp dir), the tooltip wording, wiki text.

## Acceptance (each testable with a fake clock and a fake fetch)
- With a valid token and a 200 answer the file's windows have `readAt` = poll time; two polls are never closer than 30 s; cadence is 5 min +-10 %.
- A reset poll fires at `resetsAt` + 5 s; if the window is still missing or unchanged in the answer, retries fire at +35 s and +65 s and then stop for good; a running back-off delays it.
- A pre-reset answer (past `resets_at`) is never written as a fresh reading.
- A window with `resets_at: null`, a `null` window, and a missing window are handled as in Parse (kept, absent, merged by `mergeWindows`); both absent = no write.
- The shared `mergeWindows` never gives a carried window a `readAt` newer than the one it had (a stale 90% stays visibly old).
- With the key unset, an expired token, a 401/403 (pause, early end on a changed credentials file), a 429/5xx (back-off, `Retry-After` cap), a bad body or no network, the file is unchanged and nothing throws.
- A symlinked, FIFO, group-readable (mode != 0600), foreign-owned or oversize credentials file is refused without hanging; a missing/corrupt usage file is rewritten fresh; an unsafe usage file is not written.
- No token in any log line, audit line, error, payload or test output; a fetch stub that throws an error containing the token produces no such line; the credentials file's bytes and mtime are unchanged after any poll (including 401/403); no request ever goes to the refresh endpoint; redirects are not followed; the token is not sent when TLS verification is disabled.
- `poke()` and a browser subscription trigger no Claude request; after a write `safeCheckClaude` runs without an Ollama fetch.
- 401/403 escalate 30 min, 2 h, 6 h (a written 200 resets it) and at most one early end until the next written 200; `claude_poll_failed` is logged only when its reason/status differs from the previous failed attempt (a persistent failure is not noisy); the first poll after a restart waits for the file's freshest `readAt` + 5 min.
- Independent security review of the plan and of the diff (workflow F).
