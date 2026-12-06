# Live check: the quota guard waits 6 minutes in `turn_start` with claude-bridge [lc28]

Run 2026-12-06 with `scripts/live-quota-guard.sh` (+ `scripts/live-quota-guard.probe.ts`). This is the pre-merge gate named in the design: the spike's open point was whether a long wait at `turn_start` breaks a claude-bridge tool loop while Claude Code's query is parked between two turns.

## Setup (all throwaway)
- pi 1.8.0, pi-claude-bridge 0.13.2, `claude-bridge/claude-haiku-5-5`, `--no-session --no-builtin-tools --no-mcp --offline`, `--no-extensions`, an isolated `--agent-dir` (nothing of `~/.pi/agent` is loaded), `HERDR_*` unset, print mode.
- The guard is the INSTALLED layout: the script runs `deploy/quota-guard/install.sh` with `HOME` = a `mktemp -d` dir and a temp config, so the baked paths are temp files, and pi loads `<temp HOME>/.pi/agent/extensions/quota-guard/index.ts` with `-e` (the bridge is loaded with `-e` too, because the isolated agent dir does not load it). That proves pi's own loader loads the installed layout and its `.ts` imports.
- The probe loads after the guard, so its own `turn_start` fires when the guard has returned. It logs event names, ms timestamps, `turnIndex`, `Object.keys` of the `turn_start` event (`type, turnIndex, timestamp`) and HTTP status numbers: no prompts, no headers, no keys. Its `ping` tool returns `pong`. The pi output was grepped for `sk-ant|Bearer|Authorization` before the excerpts below (no hit).
- Cost: two tiny haiku conversations. The script removes its temp dir and the ONE Claude Code project directory the bridge wrote for the temp cwd (matched by its whole encoded name `-tmp-qg-live-<token>-cwd`, never a substring; the cleanup logic has a unit test with a fake home).
- Harmless leftovers the script does NOT remove: Claude Code may keep a project entry for the temp cwd in `~/.claude.json` and small files under `~/.claude/todos` and `~/.claude/shell-snapshots`. They name only a deleted `/tmp/qg-live.*` path and can be left alone or deleted by hand.

## Runs
Times are ms since the probe loaded; the guard slices its sleep into at most 30 s and re-reads every file after each slice.

| run | what | observed | result |
|---|---|---|---|
| **A** (control, turn 0) | over file at start (5h at 99 %, reset in 40 s), prompt `Reply with the single word ok` | `agent_start` 43, the guard released `turn_start` (turn 0) at 38 459, `after_provider_response` status 200 at 39 767, `agent_settled` 39 802; answer `ok`, exit 0, 41 s | pass |
| **B** (turn 1 of a tool loop) | file under at start, prompt `Call the ping tool once, then reply with the single word done`; `ping` writes the over file (5h at 99 %, reset in 360 s) | `turn_start` turn 0 at 27, `ping` ran 1 295 - 1 298 (over file written at 1 298), turn 0 ended 1 299; **`turn_start` turn 1 released at 360 813** (about 359.5 s later, i.e. at the reset); `after_provider_response` 200 at 360 833 and 361 526; `agent_settled` 361 559; answer `done`, exit 0, 362 s | **pass** |

In B the turn-1 provider calls (status 200, no error text in the output) went through after a 6-minute wait while the bridge's Claude Code query was parked on the `ping` tool result. `turnIndex` was 0 then 1 as expected, and the `turn_start` event carries `turnIndex` (so the guard's turn-0 fallback switch would have worked).

## Decision
Both runs pass: **`CLAUDE_TURN0_ONLY` stays `false`** (the guard waits for claude-bridge at every turn). The fallback switch in `deploy/quota-guard/quota-guard.ts` stays as designed and tested, unused.

## What was proven and what was not
- PROVEN: a 6-minute (about 360 s) wait at turn 0 and at turn 1 of a bridge tool loop continues normally. Earlier: a 201 s wait on ollama-cloud (spike).
- The Agent SDK documents tool calls of an SDK-type MCP server as bounded only by `options.timeout` or the `MCP_TOOL_TIMEOUT` env var, "effectively unbounded by default" (`@anthropic-ai/claude-agent-sdk` 0.3.321, `sdk.d.ts` around line 642), and the bridge registers its server as `{ type: "sdk" }` without a timeout (`pi-claude-bridge/src/mcp-server.ts`, line 168). That is why a wait of hours is expected to behave the same, but only 6 minutes were measured: a wait of hours or days (the 7-day window) rests on this documentation, not on a run. The first real use should be watched.
- Not covered by this check: auto-compaction requests, `--no-extensions` children, a model switch mid-wait (unit-tested), the TUI status line (print mode has no UI).
