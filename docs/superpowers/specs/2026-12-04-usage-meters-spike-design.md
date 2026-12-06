# Usage meters: show Claude and Ollama subscription limits in the web UI

Status: built as a spike on `spike/usage-meters`, tested by the user on the live service, then merged into `main` (security-reviewed: key handling, extension, status bar). The status-bar chips of this design became small meters (label, thin bar, percent) in the final version; the Settings panel section is as designed. Spike-time "throwaway/no e2e" notes below describe the build phase.

## Goal
Two compact meters in the status bar and a read-only "Usage" section in the Settings panel: Claude (5-hour and 7-day window) and Ollama (included credits, or session/week on legacy plans). Live over the websocket, palette colors (amber >= 80 %, red >= 95 %), readable on a phone.

## Sources
- **Ollama** (official, documented): `GET https://ollama.com/api/balance` with `Authorization: Bearer <key>`. Credits plans: `{included:{balance_usd, allowance_usd, period:{from,until}}, purchased:{balance_usd}}`. Legacy plans: `{included:{session:{remaining_percent,resets_at}, weekly:{...}}, purchased:{balance_usd}}`. Rate limit 10 requests/min per user across keys and devices (429 + `Retry-After`).
- **Claude Max** (no official polling API): Claude Code reports plan usage as SDK `rate_limit_event`s; the pi-claude-bridge turns them into `anthropic-ratelimit-unified-*` response headers (`5h-utilization`, `5h-reset`, `7d-utilization`, `7d-reset`, `status`, ...). A small pi extension on `after_provider_response` writes the latest reading to a cache file; the server reads that file. No Claude login token is touched; the value only updates when some pi session gets a Claude reply ("as of ..." is shown). Assumption to VERIFY on the first real reading: the utilization header is a fraction 0..1 (the extension normalizes a value > 1 as a percent and the panel shows the raw value too).

## Server (src/server/usage.ts, wiring in main.ts/http.ts/ws-handler.ts, src/shared/usage.ts, protocol)
- Config (src/server/config.ts, strict like the other keys): `ollamaKeyFile` (absolute path string, default unset) and `claudeUsageFile` (absolute path, default `<home>/.cache/herdr-webui/claude-usage.json`); `ollamaBaseUrl` is NOT a config key (tests inject it; production is the constant `https://ollama.com`).
- **Ollama poller**: unset key file -> state `unconfigured`, no network. Otherwise read the key file each fetch (so a rotation works): `lstat` regular file only (no symlink/FIFO), <= 4 KiB, trimmed, printable ASCII without inner whitespace, else state `unconfigured` + ONE journal line with a fixed reason; warn once if group/other can read it (mode & 077). Fetch every 5 minutes and on first subscription, never more than once per 60 s, honour `Retry-After` on 429 (state `rate_limited`), 10 s timeout, response body cap 64 KiB, **hardcoded https origin, `redirect: "error"`** (the key must never go to another host), 401/403 -> `unauthorized`, other failures -> `unavailable`. The key is never logged, never put in an error message, never sent to a client; journal lines carry only fixed reasons and HTTP status codes. Strict parse of both shapes (finite numbers, ISO dates), anything else -> `unavailable`.
- **Claude reader**: poll the file's mtime every 10 s (`lstat` regular, <= 8 KiB); strict parse; `updatedAt` older than 6 h -> state `stale` (still shown, labeled); missing file -> `unconfigured`.
- **Protocol** (strict, same style as `settings.*`): client -> server `usage.sub` (once per connection, answered at once with the current state); server -> client `usage {usage: Usage}` pushed on change. The subscription is dropped on close; `usage.sub` is part of the client's reconnect replay.
- Types (`src/shared/usage.ts`):
```ts
export type OllamaUsage =
  | { state: "unconfigured" | "unauthorized" | "rate_limited" | "unavailable"; checkedAt?: number }
  | { state: "ok"; plan: "credits"; checkedAt: number; balanceUsd: number; allowanceUsd: number; purchasedUsd: number; from: string; until: string }
  | { state: "ok"; plan: "legacy"; checkedAt: number; purchasedUsd: number; session: { remainingPercent: number; resetsAt: string }; weekly: { remainingPercent: number; resetsAt: string } };
export interface ClaudeWindow { utilization: number; resetsAt?: number } // utilization 0..1, resetsAt epoch seconds
export type ClaudeUsage = { state: "unconfigured" } | { state: "ok" | "stale"; updatedAt: number; status?: string; windows: { "5h"?: ClaudeWindow; "7d"?: ClaudeWindow } };
export interface Usage { ollama: OllamaUsage; claude: ClaudeUsage }
```

## pi extension (deploy/pi-extension/usage-export.ts, NOT installed by the spike code)
`pi.on("after_provider_response", (event) => ...)`: when `event.headers` contain `anthropic-ratelimit-unified-*` keys, write `{updatedAt, status, windows:{"5h":{utilization,resetsAt},"7d":{...}}}` to the file (path from env `HERDR_WEBUI_CLAUDE_USAGE_FILE` or the default above): atomically (random temp name, mode 0600, rename), directory 0700, at most once per 10 s, only numbers and the status string, never headers verbatim, never throws into pi. Installed by the user by symlinking into `~/.pi/agent/extensions/`; pi sessions load it at start (workers must be relaunched).

## Client (web/src)
- `usage` signal fed by `usage` messages; `{t:"usage.sub"}` added to `wantedSubs()`.
- Status bar: two chips (`claude 5h 42% · 7d 18%`, `ollama $72 of $300` or `ollama session 75% · week 40% left`), hidden while `unconfigured`; amber >= 80 % used (credits: <= 20 % left), red >= 95 %; a stale Claude chip is dimmed with "as of 12m". Tap opens the Settings panel scrolled to "Usage".
- Settings panel: a read-only section "Usage" with both sources in full (percent bars, reset times in local time, "as of", the state text for errors such as "Ollama key rejected (401)", "Not configured: set ollamaKeyFile in config.json"), the raw Claude utilization value shown small (to verify the fraction assumption). Texts as text nodes, colors from the palette tokens, 44 px targets, no style attributes.

## Tests (spike level)
Unit only: the parsers (both Ollama shapes, garbage, huge numbers), the key-file reader (symlink, FIFO, oversize, bad characters, group-readable warning), the poller against a local fake HTTP server (ok, 401, 429 + Retry-After, redirect refused, oversize body, timeout, the 60 s floor with an injected clock), the Claude file reader (fresh, stale, garbage), protocol parse, client store, formatting of the chips. No e2e.

## Try it (what the user does)
1. `install -m 600 /dev/null ~/.config/herdr-webui/ollama.key && jq -r '."ollama-cloud".key' ~/.pi/agent/auth.json > ~/.config/herdr-webui/ollama.key` (writes the key into a file only you can read; nothing is printed).
2. Add `"ollamaKeyFile": "/home/<you>/.config/herdr-webui/ollama.key"` to `~/.config/herdr-webui/config.json`.
3. Symlink the extension: `ln -s <worktree>/deploy/pi-extension/usage-export.ts ~/.pi/agent/extensions/usage-export.ts`, relaunch the pi workers/lead; the Claude meter fills after the next Claude reply.
4. The lead switches the live service to the spike worktree (drop-in) and back.

## Non-goals
Usage history/charts (`/api/usage`), team totals, the unofficial Anthropic OAuth usage endpoint, per-model cost, alerts/notifications.
