# Worker brief queue (lc56) - design v2

Status: built, increment 1 (the lead notice of increment 2 is not built yet). v2.1 after the architect review (PASS WITH FIXES, 1 P0, 6 P1, 7 P2, all taken) and the plan review (planner, 2 P0, 8 P1, 6 P2, all taken; the changes are marked v2.1). Owner decisions (2026-12-17): a real task queue per worker; the queue holds the **full briefs the lead writes**, not one-line tasks; no nudging, no invented work.

## Problem
A pi worker ends its turn after its report and nothing hands it the next task. The lead is the only source of work, and under the "DONE wakes the lead" rule a worker that reported is idle until the lead has time to brief it again (observed 2026-12-08/09: about an hour lost). The only remedy today is `watchdog.sh` (one session, shell loop, canned nudge, unmanaged).

## Goal
The lead queues several briefs for a worker in advance. When the worker has acknowledged the previous one and is idle, the server delivers the next. When a worker is free with an empty queue, or stuck, the lead is told once. Nothing else.

## Increments (v2.1)
- **Increment 1 (the owner's pain):** the queue log, the CLI, the free rule, delivery through `hub.prompt`, install. `herdr-queue list` is the view; "queue empty" is seen there.
- **Increment 2:** the lead notice (the riskiest part: it types into the lead pane). Built only after increment 1 is live-checked.

## Non-goals
Nudging; inventing work; a queue for the lead; a web UI view (idea `2983bec1`); stall detection by screen change (`585d283d`); container sessions (refused); queueing for read-only roles (refused, see Roles); reordering (drop and re-add); expiry; moving a brief between workers; compaction of the log.

## Roles
Queue targets are the roles of the team recorded in `state.json`. v1 accepts only roles that can run a shell: `backend`, `frontend`, `tests`, `debugger` (v2.1: only when that name is a key in `state.roles`; a team with renamed roles is refused with a clear message in v1). The read-only roles `architect`, `planner`, `explorer`, `reviewer`, `secrev` have no shell, cannot run `herdr-queue done`, and are refused at `add`. `lead` is refused.

## Parts
1. **`herdr-queue` CLI** (`deploy/queue/herdr-queue.ts` + a wrapper installed like `herdr-ideas`). Commands: `add <role> <brief-path>` (a relative path is resolved against the cwd first), `list` (open and sent entries and the holds; prints the log size when over 75 % of the cap; needs no project dir), `drop <id>`, `hold [role]`, `release [role]`, `done <task>`. Same conventions as `herdr-ideas`: works only in a herdr pane (`HERDR_SESSION`), `--session NAME`, output is DATA (fixed header line, JSON-quoted values), exit codes 0 ok / 1 usage or not found or refused / 2 file problem / 3 full.
2. **Who may do what** (best effort, same-uid, documented as not a boundary; the CLI cannot check pane identity against herdr): `add`, `drop`, `hold`, `release` only when `HERDR_PANE_ID === state.lead_pane`; `done <task>` from the pane of the worker that holds that task, or from the lead pane. Every event records `by` (`lead` | `worker`). `done <task>` finds its worker from the LAST SENT entry with that task id; a repeated `done` exits 0; `drop` of a sent entry exits 0 and says it only hides the row. v2.1 project dir for `hold`/`release` (no entry yet): (1) walk up from the cwd (stop at `$HOME` or `/`) for a `.herdr-team/state.json` that passes the same checks incl. `.session === session`; (2) else the distinct `dir`s of the session's `add` events: one -> use it, several -> the one whose `lead_pane === HERDR_PANE_ID`; (3) else exit 1 "no team for session X found, run from the project dir". `add` takes the dir from the brief, `done`/`drop` from the matching entry.
3. **Queue log**: append-only JSONL `~/.local/share/herdr-webui/queue/<session>.jsonl` (dir 0700, file 0600; the ideas log lives in `.../ideas/<session>.jsonl`; NOT under herdr's own `~/.config/herdr/sessions/`). The bounded read and the `O_APPEND` append of `ideasfile.ts` become path-parameterised helpers shared by both logs (the ideas tests are the regression check); `ensureIdeasDir`'s checks (lstat, uid, 0700, realpath) apply to the queue dir. **No compaction in v1**: the log is capped at 1 MiB and `add` refuses (exit 3) when it is full; with no rename there is no append-vs-rename race. Events carry an id; the fold is idempotent by event id.
4. **Events**: `add {id, worker, brief, task, dir, by, ts}` (`id` = the Ideas 8-hex id form, `ts` = epoch ms), `sent {id, ts}` (written BEFORE the prompt), `unsent {id}` (only after a definite gate refusal), `done {task, worker, by, ts}`, `drop {id}`, `hold {worker|*}`, `release {worker|*}`. Caps: 20 open entries per worker, 200 per session.
5. **Fold semantics**: FIFO per worker; `release <w>` does not lift `hold *`, and `release *` does not lift a `hold <w>`; dropping an already-sent entry has no effect on the worker (it only hides the row); an entry is open until `sent` and not `unsent`-cancelled; the `done` for a task matches the LAST sent entry of that worker with that task.
6. **`src/server/workerqueue.ts`**: a pure `decide()` plus a service with ONE tick at a time (chained like `budgetservice.ts`), every 5 s, no other trigger.
7. **Delivery** goes through the hub (`hub.prompt`, `hub.ts` `promptImpl`), not through a spawned `herdr` process: it already refuses a pane that is not idle/done, checks the pane generation and instance, has the timeout and the rule "unconfirmed = may have been delivered, never resend", and uses the session's own socket (no `HERDR_*` env trap).
8. **Lead notice**: one batched line through `hub.prompt` to the lead pane.

## When a worker is free (all must hold)
- the worker is exactly ONE pi pane `tree.panes[state.roles[key].pane]` with `agent === "pi"`, `agentName === key` AND `pane.gen === paneGen(state.roles[key].terminal)` (pane ids restart after a session is recreated; a stale `state.json` must not aim a GO at the wrong pane); zero panes or a gen mismatch = "not running"; more than one pane with that name = refuse (a notice in increment 2);
- herdr state `idle` or `done` for >= 60 s (not `working`, not `blocked`, not unknown). v2.1 clock: `idleMs = now - (pane.since ?? firstSeen)`; the SERVICE keeps `firstSeen` per `session|pane|gen|status` (the hub leaves `since` undefined for the first tree of an instance, so after a server restart an idle worker would otherwise never become free); `decide` receives `idleMs` and never reads a clock;
- it has NO sent entry, or its last sent entry has a `done` event (the explicit ack: not a report file);
- no `hold` for it or `*`; the session is not paused by a spend limit: the budget service's `pausedSessions()` returns `undefined` until its first evaluation and that counts as PAUSED (no delivery); the pause lags the scanner by up to 60 s, accepted;
- the session is not a container session (`containers.reachOf(name) !== undefined` refuses);
- `hub.prompt`'s own gate passes at delivery time.

Known hole: a worker with no queue history that is idle for 60 s counts as free even while it waits on an answer to an intercom QUESTION. Document it: hold the worker first, or do not mix intercom dispatch and the queue for one worker.

## Delivery text and the ack
Exactly one line, starting with `GO` (never `!` or `/`), built only from validated parts:
`GO <task>: read <absolute brief path> and follow it. When it is DONE (not blocked), run herdr-queue done <task>, then send DONE <task> to <prefix>.lead with intercom send.`
`<prefix>` is `state.prefix`, not a hardcoded name. The brief content is never sent, only its path. A worker that ends BLOCKED or with a QUESTION does not run `done`: it stays not free; the lead answers and, if the work is complete, runs `herdr-queue done <task>` by hand (or `drop`s the next entry).

## Duplicate delivery
`sent` is appended BEFORE `hub.prompt`. `unsent` is appended only when the hub refuses with a definite gate error (`not_found`, `blocked`, `bad_request`). An unconfirmed prompt or an ok keeps `sent` (never resend). A crash between `sent` and the prompt gives no resend (the lead sees a sent entry with no done and gets a "no reaction" notice).

## Safety
- Brief path: absolute, real path (resolved) of the form `<dir>/.herdr-team/briefs/<name>`, `<name>` matches `[A-Za-z0-9._-]+\.md`, a regular file, not a symlink, size <= 256 KiB. Checked at `add` AND again at delivery.
- `<dir>` is derived from the brief's real path (the part before `/.herdr-team/briefs/<name>`), never from `state.json`. Then `<dir>/.herdr-team/state.json` is checked: lstat not a symlink, own uid, not group/world-writable, <= 64 KiB, valid JSON; `.session === session`; `realpath(.dir) === dir`; the role key matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$` and is in `.roles`; `.prefix` passes the same regex; `dir` matches the team script's path regex (`HT_PATH_RE`: letters, digits and `. _ - / @ + : = ,`), so no space or newline can reach the delivery text. `dir` is stored in the `add` event and rechecked at delivery.
- Task id = the whole brief file name minus `.md`, `[A-Za-z0-9._-]{1,60}` (no heuristic).
- v2.1 ownership chain (secrev): the brief file, `<dir>/.herdr-team` and `<dir>/.herdr-team/briefs` must be owned by the server's uid and not world-writable; group-writable only when the group is the user's primary group (the host umask is 0002, real briefs are 0664); the brief has exactly one link (no hardlink to a secret). This closes a rewrite by ANOTHER uid; a primary group with other members and the same uid stay documented residuals. The gap between the delivery check and the worker's later read of the brief cannot be closed by the server.
- v2.1 delivery recheck, every time before `sent` is written: `b = checkBrief(entry.brief)` must be ok AND `b.dir === entry.dir` AND `b.task === entry.task` (the log is same-uid editable); read the team FRESH with `readTeam(b.dir, session)` (nothing cached from an earlier tick), the worker must be an own key of `team.roles`, and pane, terminal and prefix come from THIS read; build `goText` inside a `try` before anything is written (a refusal writes nothing and the entry stays open); the queue dir passes `ensureQueueDir` at the top of every tick (bad_dir = no delivery); at most 64 sessions are listed per tick.
- Audit events are the server's only (the CLI is a separate process and cannot write the server audit; the log with `by` is the record of the CLI's actions): `queue_sent {worker, task}`, `queue_unsent {worker, task}`, `queue_notice {kinds}` (increment 2). No brief content, no path outside the project.
- Residual risk, documented: the text is typed into the pane like any prompt; the 60 s idle wait and the hub gate make a busy pane unlikely, but a pi dialog the owner opened in a worker pane could receive it.
- Same-uid trust: the log and the CLI are same-user surfaces (like the Ideas list).

## Lead notice (increment 2)
One batched line per tick at most, with reasons: `[queue] backend: free, queue empty; tests: no reaction to lc56-x for 10 min; debugger: not running`. A reason appears when: a worker is free with an empty queue; a sent entry has no `done` and the worker has been idle >= 10 min; a worker is not running. Rules:
- sent only when the lead pane has been idle/done >= 2 min AND the web UI sent no Reply AND no terminal input (`term.input`) to that pane in the last 2 min (the owner may be typing there; typing in a physical terminal is not covered, documented);
- at most once per 10 min; per-episode dedupe (an episode = the worker was working, then became free/stuck): a worker already listed is not listed again until it worked again; a lead that does nothing never re-triggers a notice;
- at startup every worker that is already free or stuck is marked "already listed" (a restart does not re-notify);
- no notice while the session is budget-paused;
- if the lead pane is not a pi agent (or its `gen` does not match `lead_terminal`), nothing is sent; two panes carrying one worker name give an "ambiguous" reason in the notice.

## Interaction
- Spend limits: a paused session gets no deliveries and no notices.
- Quiet hours do not hold deliveries (agent traffic, not a push to the owner).
- Server restart: the state is the log; `sent` survives; nothing is re-sent.
- No new dependency. No web UI in v1: `herdr-queue list` is the view.
- Installed by the setup wizard like `herdr-ideas` (source list entry, update/status fixtures).

## Known limits to document
- No `done` ack from the worker (it forgot, or the brief did not make it) = never fed again until the lead runs `done` or the entry is dropped.
- No nudge: a worker that ended mid-task is not poked.
- Server down = no deliveries.
- Read-only roles are not queueable (the lead dispatches those with `intercom send` as before).
- A crashed pi (agent gone) gets nothing (increment 2: the notice says "not running").
- The log is capped at 1 MiB with no compaction (about 1,500 briefs): recovery is to delete `<session>.jsonl` when `herdr-queue list` shows nothing open.
- Teams with renamed roles are not queueable in v1.
- The CLI cannot verify pane identity against herdr (best effort).
- `HERDR_PANE_ID` is unauthenticated: any process of the same user can claim the lead pane. A GO is only as trustworthy as whoever can write `.herdr-team/briefs` (a worker could queue a brief it wrote for another worker); the pane check is advisory, not a boundary, and the skill says so.
- Install provenance: the installer and the wizard's re-run copy what is in the working copy at that moment, including uncommitted edits (same as the Ideas installer).
- After a server restart an idle worker's idle clock starts at the first tick that sees an open entry for it (never early).
- The audit events carry `session`, `worker`, `task` (+ `result` / `reason`): names only.
- The 60 s idle wait is the only guard against a pane whose pi shows a dialog while herdr says idle.

## Tests
Unit, red first, mutation per rule: `decide()` table (each condition on its own: stale re-run is NOT free without ack, blocked-with-ack-missing, done ack, read-only role refused at add, `hold *` vs `release w`, budget paused, two panes with the same name, not running); fold of the log (idempotent by event id, FIFO, drop of a sent entry); brief path refusals (symlink, outside `.herdr-team/briefs`, size, name, `dir` regex); state.json checks; caps; CLI parsing, exit codes, pane authorisation (CLI tests unset all `HERDR_*` and use a throwaway `--session`); the shared log helpers with the ideas tests as regression; the service with a fake hub seam (two overlapping ticks give ONE prompt; unconfirmed is never resent; a crash between `sent` and the prompt gives no resend; a definite refusal writes `unsent`); lead notice rules (none within 2 min of a web Reply, restart seeding gives no notice, per-episode dedupe, 10 min cap, paused). One integration test of the service with a fake herdr socket/executable that logs `agent.prompt` params.
