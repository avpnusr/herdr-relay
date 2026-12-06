# Spike: live trace of agent statuses for push alerts (T1)

Run 2026-12-04, herdr 0.9.5, Linux, against throwaway sessions `webui-test-trace<6 alnum>` only (every call with explicit `--session`, `HERDR_*` and the launcher's API tokens removed from the child env).
Tool: `scripts/spike-push-trace.mjs [A|B|all]`. It records two views, both with a millisecond timestamp:

- **events**: `pane.agent_status_changed` / `pane.agent_detected` through `HerdrSocket.subscribe` (what herdr pushes to the hub),
- **snapshot**: `session.snapshot` through `requestOnce`, polled every 200 ms (what the hub can read; `panes[].agent_status`, `agents[].agent_status`, `agents[].state_change_seq`).

The traced pane is always in a workspace created `--no-focus` next to a focused decoy workspace, because focus changes the result (see (c)).
Cleanup verified by the script itself: `herdr session list --json` before and after are identical (`default`, `myproject`, `docs-site`, `trading-bot` running, `release-bot` stopped), no `webui-test-trace*` left, temp dir removed. Two earlier throwaways (a failed pi start; a manual check of the pi command line) were stopped and deleted the same way.

## Scenario A: report-agent stub (`herdr pane report-agent <pane> --source trace --agent pi --state ...`)

Times are ms since script start; "event" = pushed event, "snapshot" = first poll that showed it. `seq` = `agents[].state_change_seq`.

| reported (step) | event | snapshot (status, seq) | skipped by the hub? |
|---|---|---|---|
| working | 819 `working` (+ `pane_agent_detected`) | 822 working, 1 | no |
| idle | 2021 **`done`** | 2023 done, 2 | no |
| working | 3224 working | 3226 working, 3 | no |
| idle | 4427 **`done`** | 4328 done, 4 | no |
| working | 5629 working | 5631 working, 5 | no |
| blocked | 6831 blocked | 6834 blocked, 6 | no |
| working | 8034 working | 8037 working, 7 | no |
| idle | 9236 **`done`** | 9240 done, 8 | no |
| working then idle with no pause (A2) | 10438 `working` and `done` in the same millisecond | 10445 done, **10** | **yes**: `done -> working -> done` shows as `done -> done`, only `seq` 8 -> 10 betrays it |
| release-agent | 11941 `unknown` | 12045 unknown, agent gone | no |

A first run with the pane **focused** (single workspace) gave `idle` instead of `done` for every `--state idle` (events `working` -> `idle`, snapshot `idle`), same timings.

## Scenario B: real pi (`ollama-cloud/glm-5.3-flash`, `--no-extensions` plus the model provider and herdr's `herdr-agent-state.ts` only, `--no-session`, no tokens in the env)

| step | event | snapshot (status, seq, pane focused) | skipped? |
|---|---|---|---|
| pi started, detected | 1322 `pane_agent_detected`, 1323 `idle` | 1429 idle, 1, no | no |
| B1 prompt "Reply with the single word ok. No tools." | 4536 `working`, 5338 **`done`** | 4534 working, 2, no; 5336 done, 3, no | no (the working phase lasted about 0.8 s, a 200 ms poll still sees it) |
| B4 `herdr agent focus <pane>` (pane was `done`) | 9446 **`idle`** | 9536 idle, **3 (unchanged)**, yes | no event for `working`; `seq` does not move |
| `tab focus`, `workspace focus` (pane already focused) | none | none | n/a |
| B2 prompt "Ask me one short question about my favourite colour and stop. Do not use tools." (pane focused) | 15559 `working`, 16060 **`idle`** | 15748 working, 4; 16047 idle, 5 | no (about 0.5 s of `working`) |
| 6 s of waiting for the owner after B2 | none | none | **no `blocked`, no other change** |
| B3 approval-style prompt | none: pi has no approval/permission prompt | | |

B3: pi core asks nothing before running tools. `blocked` is only ever reported by `herdr-agent-state.ts` when some extension emits the pi event `herdr:blocked`; a grep of core pi (`@earendil-works/pi-coding-agent`), `~/.pi/agent/extensions`, `~/.pi/agent/npm/node_modules` and `~/.pi/agent/git` found **no emitter** (only the listener, and a pi-subagents test asserting it never raises it). So an owner-facing question never produces `blocked` in this setup.

## Answers

- **(a) Finish status.** A finishing agent reports `working` -> **`done` when its pane is not focused**, and **`idle` when its pane is focused** (herdr turns the stub/pi `idle` report into `done` for an unfocused pane). Both occur, never neither. `done` stays until the pane gets focus.
- **(b) `blocked`.** A pi waiting for the owner (plain question) reports **`idle`/`done`, never `blocked`**; pi has no approval-style prompt and no installed extension emits `herdr:blocked`. `blocked` is reachable only through a stub or a future emitter. For the lead, "Finished, waiting for you" is therefore the input signal and "Needs your input" stays rare, as the spec expected.
- **(c) Focus.** Focusing flips **`done` -> `idle`** (`herdr --session X agent focus <pane>`, 0.1 s, one `pane.agent_status_changed` event, snapshot `idle`). It does **not** bump `state_change_seq` and it is not a finish. Plan wording correction: `herdr pane focus` takes `--direction` and an optional `--pane` (neighbour focus); to focus a given pane use `herdr agent focus <target>`. `tab focus` / `workspace focus` of the already focused tab did nothing.
- **(d) Skips.** The snapshot is a level, events are only invalidation: a `working -> done` cycle faster than one read (A2: both events in the same millisecond) leaves **`done -> done`** in the snapshot, i.e. the finish is invisible to status comparison. `state_change_seq` still advances (8 -> 10), so a finish that happens while the previous status was already `done`/`idle` shows as a `seq` jump with an unchanged status. Real pi phases were 0.5-0.8 s long and were all seen at a 200 ms poll; the hub reads on every event, so only sub-read-latency flaps are lost. `done -> idle` by focus changes the status but not `seq`.

## Decision

The alert rule stands, with three precisions for T3 and wording for T13:

1. **Finished = lead pane transitions from `working` (or `blocked`) to `done` OR `idle`**, debounced 3 s on the class. Never alert on `done -> idle` (focus) or `idle -> done`, and never on the first status of a newly detected agent (`idle` right after `pane_agent_detected`).
2. **Blocked = `blocked`**, as designed; document that pi itself never produces it, so in practice only "Finished, waiting for you" fires for a pi lead.
3. The snapshot can swallow a very short `working` phase. The notifier does not need `seq` for the 3 s debounce design (a cycle shorter than one read is below that debounce anyway), so no extra field is required; if T3 wants to be exact it may treat "status unchanged but `state_change_seq` grew by 2 or more while `done`/`idle`" as one finish. Not adopting it is acceptable for v1.

Nothing contradicts the design: a finishing lead reports `done` or `idle`, and all statuses seen (`idle`, `working`, `blocked`, `done`, `unknown`) are in the hub's `AgentStatus`.

## Raw logs (statuses and timestamps only)

Scenario A: see the table (log lines `+ms event|snap ...`). Scenario B:

```
+  1322 event pane_agent_detected agent=pi
+  1323 event pane.agent_status_changed status=idle
+  1429 snap  pane.status=idle seq=1 focused=false
+  4331 step  prompt sent: "Reply with the single word ok. No tools."
+  4534 snap  pane.status=working seq=2 focused=false
+  4536 event pane.agent_status_changed status=working
+  5336 snap  pane.status=done seq=3 focused=false
+  5338 event pane.agent_status_changed status=done
+  9390 step  agent focus rc=0
+  9446 event pane.agent_status_changed status=idle
+  9536 snap  pane.status=idle seq=3 focused=true
+ 15401 step  prompt sent: "Ask me one short question about my favourite colour and stop. Do not use tools."
+ 15559 event pane.agent_status_changed status=working
+ 15748 snap  pane.status=working seq=4 focused=true
+ 16047 snap  pane.status=idle seq=5 focused=true
+ 16060 event pane.agent_status_changed status=idle
+ 22103 (6 s of waiting: no further event or snapshot change)
+ 23264 clean sessions after == sessions before; throwaway gone
```
