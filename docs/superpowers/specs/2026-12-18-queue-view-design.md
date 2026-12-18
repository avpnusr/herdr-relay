# Worker queue, increment 3: the queue page (lc59) - design v2

Status: v2.1 (architect design review `REVIEW lc59-design`: FAIL on the relaunch flag, P0-1, otherwise PASS WITH FIXES; all taken. Re-review `REVIEW lc59-design2`: PASS WITH FIXES, no P0/P1, 5 P2 + 2 ambiguities; all taken, the start mark moved BEFORE the start). v1 approved in the conversation on 2026-12-18 (approach A, read-only). **Owner decision (2026-12-18): relaunch detection by a start time the team script records (option 1).** Idea `2983bec1` "A visible task queue per worker". Builds on the worker queue (lc56, `2026-12-17-worker-queue-design.md`) and the lead notice (lc58, `2026-12-18-queue-lead-notice-design.md`). Choices marked **(call)** are the lead's; the owner can change them.

## Problem
The queue exists only as a command (`herdr-queue list`) in the lead's pane. From a phone the owner cannot see what is queued for each worker, what a worker is running, or what finished. Nor can they see the one case the log hides: a brief typed into a worker that was **relaunched** afterwards (the new pi never saw it; the entry stays "running" until someone notices).

## Goal
A read-only page per session that shows, for each queueable worker: held or not, whether its pane is there and what it is doing, the running brief, the queued briefs, the last finished ones, and a **relaunched** warning. Nothing on the page changes the queue.

## Non-goals
- No write from the browser: no hold, release, drop, add. Acting stays with the lead's `herdr-queue`.
- No brief text, no brief path, no project directory, no pane id, no `gen` on the wire.
- No push, no alert, no Activity row. The lead notice (lc58) is the alert.
- No history beyond the log's own entries; no chart. Only the four queueable roles (`QUEUE_WORKERS`) are listed.

## Anti-goals
- Not a second source of truth: the page shows the fold of the same log the service uses, with the same rules (`lastSent`, `openEntries`, `isHeld`), not its own idea of "running".
- A page open never changes the service: no write to the log, no change to the lead notice's clocks or episodes, no audit event.

## Approaches
- **A. Ask and answer (chosen).** The page sends `queue.get {session}` when it opens and every 5 s while visible; the server folds the log and answers `queue`. Like `budget.get`. No new server state.
- B. Subscription pushed on change, like the Ideas view: instant, but a watcher or poll on the server, subscription slots and cleanup for little visible gain.
- C. Plain HTTP GET: breaks the pattern (every other view uses the one websocket and its limits).

Relaunch detection (owner picked 1 of 3):
1. **A start time in `state.json` (chosen).** The team script records `.roles[<role>].started` (epoch ms) when it is about to start pi in a role's pane. The page warns when the running brief was sent before it.
2. ~~`gen` on `sent`~~: a relaunch restarts pi in the SAME pane and the same terminal id, so `gen` (sha256 of the terminal id) does not change; only a herdr restart or `down` + `up` would show. Verified on the real host: the same terminal id before and after a relaunch.
3. ~~No flag.~~

**No log change.** The log format, the parser and the fold stay as they are.

## The team script change (the only write-side change)
- `ht_state_mark_started KEY` in `team-setup/lib/herdr-team-lib.sh`: sets `.roles[KEY].started` to `date +%s%3N` and calls `ht_state_save`. It does nothing in a dry run (the jq edit must not run either).
- **(call, architect P2-5) Written BEFORE `ht_start_agent`**, once the pane verifiably has no pi: in `up` just before the start (~l.709), in `relaunch` just before the start (~l.824) which is only reached after `ht_wait_exit` succeeded or when no agent was running. It is written even if the start then fails or pi comes up late or by hand (nothing can be delivered while the pane has no agent, so a brief to the NEW pi can never predate the mark; a brief to the old pi is flagged). Never for a SKIPped role and never when `/quit` or `ht_wait_exit` failed (the old pi may still be alive); never in a dry run.
- **Robust under `set -euo pipefail`** (both scripts): the mark must never abort the run. It takes the value from `date +%s%3N`, checks it against `^[0-9]{13}$` (a `date` without GNU `%3N` prints a literal `3N`), and on ANY failure (bad value, jq error) skips the mark and returns 0. The jq edit runs on the global `STATE` in the current shell, never inside `$(...)` as a pipe stage or a subshell, so every later `ht_state_save` carries it.
- `ht_state_set_role` replaces the whole role record, but only when a tab is newly created on `up`; a re-`up` of a tab that still exists, a SKIP and a FAIL keep the old `started`.
- The state `version` is not bumped: the field is optional; an old reader ignores it.
- Rows in `team-setup/tests/test-plan.sh`: `up` writes a 13-digit `started` per role it starts; `relaunch` replaces it with a later one; a skipped role keeps its old value; a start that fails AFTER the mark still has it; a `/quit` or exit-wait failure writes none; a dry run writes none; a fake `date` that prints `3N` writes none and the run still completes (exit 0, every role handled); the value is within a few seconds of `date +%s%3N`.
- Docs: `team-setup/README.md` and `docs/DESIGN.md` name the field. The deployed copy is refreshed with `bash scripts/deploy-team-setup.sh` after the release gate.
- `readTeam` (`src/server/queuefile.ts`) returns `started?: number` per role when it is a safe integer ≥ 0; anything else is ignored, the record is NOT refused (a bad `started` must never stop deliveries). The field is added by a spread ONLY when valid (never `started: undefined`, so existing whole-object `deepStrictEqual` checks on role objects stay green). `Team["roles"][k]` gets the optional field; `queuefile.test.ts` covers present, absent, string, negative, float, huge. The installed CLI copy ignores the field.

## The answer
`queue.get` `{ t, session }` (strict keys, `isSessionName`). The server answers `{ t: "queue", session, ...QueueAnswer }`:

```
QueueAnswer = { state: "ok" | "none" | "too_large" | "unknown" | "container",   // none = no log; container = a container session (explicit, so the page says why); unknown = not running or disconnected, or `hub.tree(session)` is undefined while the session is listed as running
                holdAll: boolean, skipped: number,
                workers: QueueWorkerView[] }
QueueWorkerView = { worker: string, held: boolean,
                    pane: "ok" | "absent" | "duplicate" | "unknown",
                    status?: "idle" | "done" | "working" | "blocked" | "unknown",   // only when pane is "ok"
                    running?: EntryView,
                    relaunched: boolean,
                    queued: EntryView[], queuedCount: number,     // first 20 in FIFO order; the count is the real number
                    doneCount: number,
                    done: EntryView[] }                           // the last 3 done entries, newest first (by doneAt, ties in file order)
EntryView = { id, task, by, addedAt, sentAt?, doneAt?, dropped?: true }
```
- **Workers listed:** only `QUEUE_WORKERS` (backend, frontend, tests, debugger), in that order, and only those with an entry or a hold. An empty queue: `workers: []`. (The parser accepts any role in `add`/`hold`; those are not shown, the answer stays bounded.)
- **running** = `lastSent(q, w)` when its `doneAt` is undefined (the same rule as `decide`). NOT "any older sent entry that is not done". A dropped one is flagged `dropped` (the worker may still have it).
- **relaunched** = `pane === "ok"` and `running` set and `roles[w].started` set and `running.sentAt < started`. False in every other case (an absent pane is "worker not running", a different message). Same host clock; strict `<`.
- **pane** (the service's real rule: `matches` = a pi pane at the recorded pane with `agentName === w` and `gen === paneGen(roles[w].terminal)`; `panes` counts the pi panes named `w` ONLY when `matches` is true, else 0): `ok` = `matches && panes === 1`; `duplicate` = `matches && panes > 1`; `absent` = `matches` is false for ANY reason (role missing from `state.json`, no pane, wrong agent, name or gen, even when other panes carry the name); `unknown` = `readTeam` failed or no `add` entry gave a project directory.
- `too_large` (log over the read cap) answers `state: "too_large"`, no workers; the page says so in one line.
- `task` passes `TASK_RE`, `worker` passes `ROLE_RE` (the parser guarantees it). No other log text is sent. The answer holds no `dir`, `brief`, pane id, terminal id or `gen`; a test serialises the answer and searches for them.

## The service: `view(session)`
- A standalone `createQueueView(deps)` (`src/server/queueview.ts`; it gets the hub, the queue dir and `isContainer`, and by construction cannot reach the worker queue service's state), built on ONE pure matcher `matchWorker(tree, rec, w) -> { p, matches, panes }` **extracted** from the two copies that exist today (`noticeFacts` and the delivery loop in `workerqueue.ts`; `decide` only tests `panes !== 1`). Both use the extracted function and `view` is the third user; their behaviour does not change (the existing tests are the proof).
- `view` MUST NOT call `noticeFacts`, and MUST NOT touch `firstSeen`, `seenKeys`, `skippedSeen`, `ns.*`, `audit`, `checkBrief`, `prompt`, `appendQueue`. It needs no idle clock.
- `view` uses `d.hub.sessions()` (state running only; `disconnected` and unknown answer `unknown`), `d.isContainer` (container: `container`), `d.hub.tree`, `readQueue`, `readTeam` (dir of the latest `add`, as the notice does), and the fold helpers of `src/shared/queue.ts`.
- **(call) Load:** each ask is a sync read of up to the log cap (2 MiB), `foldQueue` and `readTeam`, at most 4 asks/s per connection. The 200 cap is on OPEN entries only; done and dropped entries pile up (bounded by the 1 MiB add cap, thousands of entries) and `foldQueue` does an `entries.find` per sent/done/drop line, so a very old log costs real event-loop time. Accepted with a `shortcut:` comment (`memoise on size and mtime if logs ever get large`); realistic logs are small.

## Server wiring
- `protocol.ts`: `{ t: "queue.get"; session }` (client) and `{ t: "queue"; session } & QueueAnswer` (server); strict parse (`hasOnlyKeys`).
- `ws-handler.ts`: `case "queue.get"`: a dep `queue?: (session: string) => QueueAnswer` (sync); an **absent dep is silent**; the call is wrapped in try/catch and a throw answers nothing (the connection stays usable); its OWN 4/s fixed window (`askWindow("queue.get", 4)`, never shared with `budget.get`); a malformed one maps to ref `queue.get`; the answer goes through `send`. No audit event.
- `main.ts`/`http.ts`: pass `queue: (s) => workerQueue.view(s)`.

## The client
- **Route** `#/s/<session>/queue`. Every place that knows `ideas` learns `queue` (the architect's list): `route.ts` (Route union, `QUEUE_RE`, `queueHref`); `nav.ts` (Resolved kind and predicate: running or disconnected sessions); `shellstate.ts` (`Selection.queue`, `selectionOf`, `statusBarText` "· Queue", the `emptyMessage` route list); `Shell.tsx` (`lastSpace` must skip the queue view like the ideas view; the main-area switch); `TabStrip.tsx` (prop and chip); `app.css` (chip rules, the `.tabstrip.renaming` hide, the phone rules). Tests: `route.test`, `nav.test`, `shellstate.test`, and `ideasview.test` (its strip regex must still match).
- **Chip** next to the Ideas chip. **(call)** Shown for every running session (no container filter on the client: `containersStatus` may still be undefined). The page's sentence comes from the answer's `state`: `container`: "The queue is not available for container sessions."; `unknown`: "This session is not running, so there is no queue to show."
- **store.ts**: an error route `m.ref === "queue.get"` BEFORE `failInFlight` (a refused ask must not end an open New-session dialog or reach the `lastError` banner); the bare-`bad_request` plus in-flight version-skew line for an old server; `case "queue"` with a client-side parse and validation of the answer (like `parseBudgetAnswer`); `queueHooks` including reset. `queue.get` is not replayable (`ws.ts`).
- **Ask loop, per session** (a new module, a copy of the pattern in `budgets.ts`, but keyed by session): asks at once, then every 5 s while the page is visible; **when the shown session changes the loop restarts, and an answer whose `session` is not the current one is dropped** (a late answer for session A must never render on B's page); no answer in 5 s ends as "no answer" until the connection returns.
- **Page**, one block per worker: name, pane state (`working`, `idle`, `done`, `blocked`, `not running`, `two panes`, `unknown`), a `held` badge, the running entry ("sent 4 min ago, waiting for done"), the queued entries in order ("and N more" when `queuedCount` > shown), "finished N (latest: task, 2 min ago)", and when `relaunched`: "This worker was restarted after this brief was sent; it may not have it." A `dropped` running entry says "dropped; the worker may still have it". A running entry whose worker pane is `absent`: "worker not running; this brief may be lost". Session level: "all workers held" when `holdAll`; "No queue yet" for `none` or `[]`; one line each for `too_large` and `skipped` > 0.
- Ages use `age.ts`; times are the server's clock. Herdr/log text only as text nodes; no `style` attributes (CSP); no new dependency; existing test ids kept; new ones `queue-chip`, `queue-page`, `queue-worker-<role>`, `queue-relaunched-<role>`. Phone-first: one column, blocks stack, no horizontal scroll.

## Security
- Read-only, behind the normal login; only the own-user queue dir is read through the existing `readQueue` (symlink and size rules already there). The session name is validated before it touches a path; a session that is not live answers `unknown`, so there is no file-existence oracle.
- The wire carries only validated role names, task ids, times, counts, enums and booleans.
- The team script change writes one integer into the team's own `state.json` through the existing atomic writer; `readTeam` already refuses a state file that is not owned by the user or is group/world-writable.
- Accepted: anybody who can write the log or `state.json` can show any task or a false warning (same trust as the queue itself).

## Tests (the builder's list)
- `team-setup/tests/test-plan.sh` rows above.
- `queuefile.test.ts`: `readTeam` and `started` (see above).
- `workerqueue` unit: `view` for every pane state, held, holdAll, dropped running, `relaunched` true/false/no-`started`/pane not ok, the running rule (`lastSent`, older unacked is not running), done list (last 3 newest first, `doneCount`), `queuedCount` over 20, `too_large`, `none`, container, not running, disconnected; the serialised answer holds no `dir`/`brief`/pane/terminal/gen string; **`view` leaves the notice state and the delivery clocks untouched** (call it between ticks and compare); the extracted `matchWorker` leaves delivery and notice behaviour unchanged (all existing tests green).
- protocol and ws-handler: strict keys, own window (a burst of `budget.get` does not use up `queue.get`), absent dep silent, a throwing dep keeps the connection, error ref route.
- client: ask loop per session (switch drops a late answer, version skew, no answer), the view model (every sentence), route + nav + shellstate, the chip, no `style` attribute, hostile task text (`<b>`) as text, one e2e with the fake herdr and a planted log + `state.json` (running + queued + relaunched).
- Mutation checks as for lc58 (drop the `<` comparison, drop the window, share the window, let the view touch the notice state, accept a late answer for another session).

## Left to the builder
The exact sentences (short, plain), the CSS, the wording of the chip, file split (keep every write small).

## After the release
- Re-run `bash deploy/queue/install.sh`: `queuefile.ts` is part of the installed queue program, so Setup shows it as stale until then.
- Refresh the deployed team script with `bash scripts/deploy-team-setup.sh`; running teams get `started` at their next `up` or `relaunch` (until then no flag, no harm).

## Known limits (to go into the wiki)
- An unreadable log (a symlink, a permission error, a directory) shows as "No queue yet"; the service delivers nothing from it either.
- Two script runs at once on one team (for example the web UI's `up` and the lead's `relaunch`) write `state.json` last-writer-wins; the existing `.model` edit has the same limit.
- The page reads the team directory from the latest queued brief, delivery from the head entry's; they differ only when one session has queued briefs from two projects.
- The page shows the queue as the log says: a worker that forgot `herdr-queue done` still shows "running". The lead notice (lc58) is what warns about that.
- `relaunched` needs a team started or relaunched with the new script; before that no warning is shown. A pi restarted by hand (not by the team script) is not detected.
- The page is the server's view at ask time (5 s); it does not show a draft the lead is writing.
