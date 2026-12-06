# Start a team from the web (design, rev 3)

Status: rev 3 (+ amendments from the plan reviews: limiter per login, `teamAgentCap` config), folded with a builder check and two rounds of Opus design and security review (all "OK with notes"); for the owner's approval.
Brainstormed with the owner on 2026-12-05; the owner chose approach C. Touches two repos: `herdr-webui` (this one) and `herdr-team-setup`
(the team scripts, the owner's own repo, next to this one).

## Intent and why
Today the web UI's "New session" dialog creates a herdr server, a workspace and ONE pi (the lead). Getting a team around that lead means going
to a terminal and running `herdr-team-full.sh up` or `herdr-team-small.sh up` by hand. The owner works mostly from a phone and wants to start a
team from the web, choose how big it is and which workers it has, so the scale fits the job, and get a sensible suggestion for the size. The owner
knows roughly what the project is about and will answer a few questions in the dialog; the suggestion comes from those answers. After the team is up
it just stands ready: the owner talks to the lead next. Nothing is typed into the lead automatically.

## Goals
1. In the New session dialog the owner can choose **Solo** (today's behaviour) or a **team**: three short questions, a **suggested role list with a reason per
   role**, every role tappable, one confirm screen, then start.
2. One source of truth for roles: the team scripts. The web UI shows the roles and lanes the scripts have.
3. The team is built by the existing, tested script code, not by a second implementation in Node.
4. Progress shows in the existing step display; a team that only partly started is reported by role name and the session and lead stay untouched.

## Non-goals
- No choice of models or personas in the dialog (each role keeps the model from the script's table, shown read-only as a cost hint).
- No roles beyond the script's table (the 9 of the full team). A new specialist later = one more row in the script table; the dialog follows by itself.
- No team for an EXISTING session, no `down` / `relaunch` from the web, no first message to the lead, no money estimate, no remembered answers (memory only).
- `herdr-team-small.sh` stays for the command line; the web never calls it (see "My calls").

## Anti-goals (a failure even if it technically works)
- A command, path, role name or text from a request reaching a shell, or any shell in the chain.
- More agents than the confirm screen showed; any agent started without the confirm.
- A half-started team stopping or deleting the healthy session or its lead.
- Script output (paths, errors, stderr) reaching the browser or the journal; only fixed fields and allowlisted role keys.
- The suggestion presented as fact: it is a proposal with reasons, every role stays changeable.
- Team starts that race, loop, or exhaust the host (process cap, per-login rate, one at a time).
- A failure the server could have foreseen happening AFTER the session was created (name, directory, existing team state: all checked up front).

## Approaches considered (the owner picked C)
- **A. Call the existing scripts as they are** (`small` / `full`): smallest, but "pick roles" does not fit fixed tables.
- **B. Re-implement the team start in the server**: full control, but duplicates ~750 lines of hardened bash and the copies drift.
- **C. The scripts stay the engine and gain `roles --json` (the catalogue) and `--roles a,b,c` (a subset)**; the web validates the choice against the catalogue and passes plain arguments. **Chosen.**
- Rejected: asking the lead pi to start its own team by typing a command (cannot be checked from the server).

## What the owner decided
Approach C. The owner answers questions and the suggestion follows from them (no model call). Sizes are labels over a role list; every role stays tappable; a confirm screen
shows the agent count first. After the team is up nothing is sent to the lead.

## My calls (proposals the owner can overrule)
- Questions: *job* (new project / add a feature / fix bugs / clean up / review or research), *touches* (backend, UI, data, security-sensitive, deploy; none checked = none), *length* (hours / a day or two / several days).
- One code path: every team starts through `herdr-team-full.sh up --roles <list>`; with at most 4 roles all land in ONE tab `crew` (2x2, like the small script), with more the table's tabs (`design`, `build`, `verify`).
  Full = all 9. So a "Small" team has the intercom names `<session>.explorer|backend|tests|reviewer` (the small script's `builder` is `backend` here); the small script is unchanged for the CLI.
- **The lead is named at its start**: when a team is requested, the lead pi is started with `--name <session>.lead` (the lifecycle's agent start gains an optional pi-argument list after `--`, like the script does for its own lead). No `lead-alias`
  step, nothing typed into the lead, no idle race. The lead does not get `lead-guidelines.md` as a system prompt (the file does not exist yet when it starts); the done text tells the owner to ask the lead to read `.herdr-team/lead-guidelines.md`.
- The script is run from the owner's working copy of `herdr-team-setup` (config `teamSetupDir`). Agents running as the same user can edit that copy; the ownership checks only defend against OTHER users. Accepted and documented.
- `.herdr-team/` in the project: the scripts write it and add it to `.git/info/exclude` (git status stays clean); nothing tracked is touched. A project that already has a `.herdr-team/state.json` (the owner's CLI team) or that tracks `.herdr-team` is refused up front with a clear text.
- Resource guard (constants, not config): at most 3 team starts per hour PER LOGIN and 6 per hour overall (a stolen cookie cannot use up the owner's quota), counted only once a request has passed the pre-flight (a typo does not use one up); and no team start when the agents already running in the hub tree plus the new ones (roles + lead) would exceed the config key `teamAgentCap` (default 30, 0 = no cap). The count is approximate: the hub sums all listed sessions, terminal-started ones too, and misses sessions that are not running.
- Second repo: `herdr-team-setup` changes are signed commits on its `main`, subject tag `[lc25]`, never pushed without the owner's word, with the same reviews as this repo; the script tasks come first, the web tasks build on them.

## The dialog (sketch)
```
New team
Project folder [ /path/to/project ]       Session name [ myproj ]
Team:  (•) Solo   ( ) Team

What is the job?      ( ) new project (•) add a feature ( ) fix bugs ( ) clean up ( ) review / research
What does it touch?   [x] backend [x] UI [x] data [x] security-sensitive [ ] deploy
How long?             ( ) hours (•) a day or two ( ) several days

Suggested: Custom, 8 workers          [Reset to suggestion]
 [x] explorer   glm-5.3-flash   existing code to map
 [x] planner    sonnet-5-5      lasts more than hours
 [x] architect  opus-5-5        three areas touched: design is hard to undo
 [x] backend    glm-5.3         touches backend
 [x] frontend   sonnet-5-5      touches UI
 [x] tests      minimax-m3.1    every change needs tests
 [x] reviewer   opus-5-5        a second pair of eyes
 [x] secrev     opus-5-5        security-sensitive
 [ ] debugger
 [ Start team ]   (the sketch: backend + UI + data = three areas, hence the architect)
-- confirm --
 Start 9 agents (the lead + 8 workers)? Models: Opus x3, Sonnet x2, other x3 (+ the lead). They cost money while they work.
 [ Back ] [ Start 9 agents ]
```
Unavailable roles (persona file missing) are greyed and not selectable. The suggestion recomputes while the owner has not touched a role chip; after the first touch the owner's selection wins and
a "Reset to suggestion" button restores it. Selecting no role = Solo. Model labels = the last path segment; the confirm tally classifies by `opus` / `sonnet` / other; the lead is counted in the agent number and named, not tallied.

## The suggestion (pure rules, `src/shared/teamsuggest.ts`; documented in the README)
Areas = backend, UI, data, deploy (security-sensitive is a flag, not an area). Only roles present and available in the catalogue are ever suggested.
| role | suggested when | reason shown |
|---|---|---|
| explorer | job is not `new` | existing code to map |
| planner | job in {new, feature, cleanup} and length is not `hours` | work that lasts more than hours needs a plan |
| architect | job is `new`, or length `several days`, or 3 or more areas touched | design decisions that are hard to undo |
| backend | touches backend, data or deploy; or no builder is otherwise selected and job is not `review` | server side, or "someone has to build it" |
| frontend | touches UI | UI work |
| tests | job is not `review` | every change needs tests |
| reviewer | not (job `fix` and length `hours`) | a second pair of eyes |
| secrev | touches security-sensitive, or (job `new` and touches deploy) | a security-minded read-only review |
| debugger | job is `fix` and length is not `hours` | root cause of failures |
**Override:** job `review` is applied as a filter AFTER the table: only explorer, reviewer, secrev (when security is touched) and architect (when length is several days) survive.
Size label: empty = Solo; exactly {explorer, backend, tests, reviewer} = Small; all nine = Full; else `Custom (N workers)`. Table-driven unit tests cover every row, the override and the labels.

## Protocol (`src/shared/protocol.ts`)
- `session.new` gains an optional `team: { roles: string[] }`: strict (`hasOnlyKeys`), `roles` 1..9 strings, array length checked BEFORE the elements, each `^[a-z][a-z0-9]{0,19}$`, no duplicates.
  Absent = Solo (today's message byte for byte). An invalid `team` is a PARSE FAILURE, never silently Solo. When `team` is present the parser also requires `name.length <= 41` (the script's limit) and the cwd to match the script's path
  rule `^/[A-Za-z0-9._/@+:=,-]*$` (a shared constant with a comment pointing at the script's `HT_PATH_RE`); the server repeats the check on the realpath'd directory. Roles are validated again against the catalogue before anything runs. Because a parse failure is answered bare (no progress), the DIALOG applies the same rules client-side first (`formProblems` gains the 41-character limit and the path rule when Team is chosen): nothing is sent, nothing spins.
- `team.catalog` (client -> server, no fields) and `team.catalog` (server -> client): `{ roles: { key, model, lane, available }[] | null }` (the script's `persona`, `tab`, `thinking` are dropped on the way). `null` = feature off or catalogue unreadable (the dialog then offers Solo only).
  Strings are validated against fixed patterns and caps (key `^[a-z][a-z0-9]{0,19}$`, model the script's model pattern, lane plain text <= 200 chars rendered as text nodes), whole-answer cap 64 KiB. The dialog requests it ONCE when it opens (Solo stays the default).
- `session.progress`: `step` gains `team` (between `agent` and `done`). `done` for a team start carries `team: { started: number; failed: string[]; reason?: 'timeout' | 'script_failed' | 'stopped' }` (`failed` = allowlisted role keys only). For team starts the dialog STAYS OPEN on `done`
  (a team result panel with an "Open session" button and a "Close" button); for Solo it closes and navigates as today.

## Server (`src/server/team.ts`, wiring in `lifecycle.ts`, `ws-handler.ts`, `main.ts`, `config.ts`, `herdr/cli.ts`)
- Config `teamSetupDir` (absolute path of a `herdr-team-setup` clone). Absent = feature off (catalogue `null`, `team` refused `bad_request`). Checked at startup and before every run: every path component from `/` down to the dir is owned by root or the service user and not group- or world-writable (a root-owned ancestor with the sticky bit, like `/tmp`, is allowed: others cannot rename our entry);
  the dir, `herdr-team-full.sh`, `lib/herdr-team-lib.sh` and `templates/` likewise; the script is a regular file; the persona files the chosen roles use (and their directories) are owned by the service user and not group/world-writable. Every directory of `PATH` (`cfg.sessionPath`) must be owned by root or the service user and not group/world-writable without the sticky bit, else the feature is off (catalogue `null`, one fixed-reason audit line): `jq`, `git`, `pi` and coreutils come from `PATH`. "Before every run" includes the catalogue exec. The script runs as `execFile("/usr/bin/bash", [script, ...args])` (no shebang lookup).
- Environment: `childEnv(process.env)` (the existing function: drops every `HERDR_*`, keeps what herdr needs to find its sessions, incl. `XDG_CONFIG_HOME`), plus `PATH=cfg.sessionPath` and `HERDR_BIN=cfg.herdrBin`. Nothing else.
- Catalogue: `<dir>/herdr-team-full.sh roles --json` (no session, no herdr call), strict validator, ONE cache TTL of 60 s for successes and failures alike (the cache is also the exec rate limit). A missing `jq`/`bash`/`pi` makes the catalogue `null` and writes one fixed-reason audit line.
- **Pre-flight, before the server step** (next to the realpath checks): name <= 41; resolved dir matches the path rule; `<dir>/.herdr-team` is not a symlink and `<dir>/.herdr-team/state.json` does not exist (`ENOENT`); `.herdr-team` is not tracked by git
  (`git -C <dir> -c core.fsmonitor=false -c core.hooksPath=/dev/null ls-files -- .herdr-team`, 5 s; a MISSING git skips the check, but a git ERROR other than "not a git repository" (for example exit 128 "dubious ownership" in a foreign repo) REFUSES: a repository that ships its own `.herdr-team/lead-guidelines.md` could otherwise inject prompts into the team); an existing `<dir>/.herdr-team` with any entry not owned by the service user is refused; then the team-start limiter (3 per hour, global, counted here) and the 30-agent cap (approximate). Any refusal is a `bad_request` or `limit` progress answer and NOTHING has started.
- **Lead**: with a team the lifecycle's agent start passes the lead name through ONE typed parameter, `agentStart(bin, session, pane, name, timeout, leadName?)`, where `leadName` must equal `${session}.lead` and match `^[A-Za-z0-9][A-Za-z0-9._-]{0,40}\.lead$`; `cli.ts` builds `["--", "--name", leadName]` itself (no free pi-argument list, since herdr types the pi command line into a shell).
- **Team step**: placed AFTER `waitDone` (the hub sees the session), outside the `agentOk` try; `runTeam` never throws and returns `{ started, failed, reason? }`; any internal error means all roles failed. It runs
  `bash herdr-team-full.sh up --session <name> --dir <resolved dir> --roles <canonical list>` (table order, argument order ignored; the prefix defaults to the session name). Afterwards `hub.refresh()` and, after a 5 s grace for a start herdr already accepted, `failed` = selected keys with no pane whose `agentName` equals the key; exit code 0 means none failed.
  There is no `status --json` and no `lead-alias` call.
- Process handling: `spawn` detached in its own process group, stdin closed; stdout/stderr drained and only a 64 KiB tail kept (never `maxBuffer`, which would kill the child); the child has its OWN deadline = op ceiling - (2 s SIGKILL delay + 5 s grace + the refresh time + 5 s margin); on the deadline, on `stopSession` of that session, on logout-all and on server shutdown the group gets SIGTERM, then SIGKILL after 2 s. On shutdown `lifecycle.closing()` fires the team kill BEFORE the 15 s drain.
  Output never leaves the process: no stderr in the journal or to the browser, the log carries only the fixed `reason`.
- Ceiling: `runLocked` takes a ceiling parameter; team starts use `CEILING_MS + TEAM_MS` (150 s + 180 s = 330 s, pinned like `STEP_BUDGETS`); the client's pending limit for a team start follows (340 s). The op ends `done` with `team.failed` and never `failed: timeout` for a healthy session: `TEAM_MS` is budgeted AFTER the existing step budgets and `waitDone`'s 30 s (one test pins `STEP_BUDGETS` + `waitDone` + the team minimum of 90 s + the graces <= `CEILING_MS + TEAM_MS`). A `waitDone` timeout keeps today's `failed: timeout` and runs no team.
  The team step runs under the existing one-at-a-time mutex: `new` / `start` / `delete` answer `busy` for up to ~5.5 minutes; **Stop is the kill switch**, but today `stopSession` refuses a name that is in flight, and the new-session op holds the name for its whole run. So the lifecycle keeps a `teamAbort` map (name -> kill function) while the team step runs; `stopSession` checks it BEFORE the in-flight refusal: when an entry exists it kills the group (SIGTERM, SIGKILL after 2 s), awaits the exit and proceeds with the stop. The op then ends `done` with the unstarted roles in `failed` and `reason: 'stopped'` and never touches the session again. `logoutAll` cancels every registered team start the same way (a revoked cookie must not keep starting agents).
- A service restart (TimeoutStopSec 20, control-group kill) or a browser disconnect mid-team: the op result only reaches the audit (a dialog closed before `done` loses the result panel too; the tree is the truth); the scripts' `state.json` lets the owner finish or clean up with `down`. Documented, no extra handling.
- Audit: `team_start { name, workers, started, failed, reason }` (numbers and fixed strings) and `roles: "a,b,c"` (allowlisted keys, table order); refusals as `session_new` refusals with a code. Never a path, stderr or argument line.

## Script changes (`herdr-team-setup`)
- `herdr-team-full.sh roles --json` -> `{"roles":[{"key","model","lane","available"}]}` (+ `persona`, `tab`, `thinking` for the CLI); handled before the session requirement and before `ht_find_tools` (no herdr call). `available` = the persona file exists.
- `--roles a,b,c` for `up` / `plan`: filtered BEFORE the persona check (a missing persona of an unselected role is no error), table order, unknown / duplicate / empty refused, and `--roles` together with `--rename` refused (the web never renames); at most 4 selected roles go to one tab `crew`, more keep their table tabs.
  `state.json` records `selected_roles` and the tab labels; `status` takes the tab from the state, a later `up` with a different selection is refused ("run `down` first"); a state without `selected_roles` (every existing v2 state) means the variant's full table, so a plain re-`up` over an old state keeps working; everything else (`relaunch`, `down`) works unchanged on the recorded roles.
- Git hardening: every `git` call in the scripts gets `-c core.fsmonitor=false -c core.hooksPath=/dev/null`; the `.git/info/exclude` line is only written when the resolved git dir lies under the project dir; `ht_resolve_dir` mirrors the web pre-flight (a git error other than "not a repository" and a foreign-owned `.herdr-team` entry refuse).
- The offline test plan (`tests/test-plan.sh`, fake herdr) gets rows for each of these; all existing rows stay green; the README documents the new options. `herdr-team-small.sh` and its tests are untouched.

## Web UI (`web/src/NewSessionDialog.tsx`, new `TeamPicker.tsx`, `team.ts`, store additions)
- Team section as sketched: answers, role chips (`<button aria-pressed>`, `min-height: var(--tap)`, text nodes, no `style=`, palette tokens only), reasons, label, Reset button, confirm screen, result panel. English text, memory only, cleared on close.
- Submit sends `session.new` with `team` only when Team is chosen and at least one role is selected. The store keeps the `team` result of the `done` message in a slot the dialog reads before it closes itself; for a partial failure the panel names the roles and says the session and lead are fine; it always carries the line "Ask the lead to read `.herdr-team/lead-guidelines.md`".
- `STEPS` gains `team`; the pending limit becomes 340 s for team starts.

## Security notes (for the re-check)
- Only these reach a process: the configured script dir (config, never a request), the session name (pattern + <= 41), the realpath'd dir (script path rule), and role keys that passed pattern, then catalogue, then canonical ordering. Argument arrays only, no value can start with `-`.
- A hostile or broken catalogue is rejected as a whole; `lane` is display text. Other sessions are untouched: `--session` is always explicit, `childEnv` drops `HERDR_*`, the new name is the one the lifecycle just created.
- A stolen browser session gains what New session gives it today (pi in any directory, Reply) plus: up to 9 more idle agents per team, under 3 team starts per hour, the 30-agent cap and `MAX_RUNNING`. Agents make model calls only when prompted.
- The scripts write `.herdr-team/` into the chosen directory and append to `.git/info/exclude` (only under the project dir after the hardening); no tracked file is touched.

## Tests
- Scripts (offline fake herdr): `roles --json` shape and `available`; `--roles` of size 1..9 (crew at <= 4, table tabs above), unknown / duplicate / empty / argument order, a missing persona of an unselected role, `selected_roles` and the refused different re-`up`, `status` tab labels, git hardening flags and the exclude-only-under-project rule.
- Server: protocol parse table (strict keys, array before elements, patterns, duplicates, invalid `team` = parse failure, name > 41, path rule); catalogue validator with hostile input and the TTL cache; runner with a fake script dir (argument arrays recorded; a role with `;`, `$()`, spaces, newlines refused before any spawn; env equals `childEnv` keys + `PATH`, `HERDR_BIN`; deadline kills the group; output tail cap; stop kills the group; shutdown kills the group; stderr never in audit/progress);
  config ownership/mode checks (incl. a writable parent, templates, persona); pre-flight refusals (existing state.json, tracked `.herdr-team`, symlink, name/path) leave nothing started; limiter and agent cap; lifecycle integration with the fake herdr (team failure keeps the session and lead; one at a time; `done` carries the result; ceiling and client pending limit pinned together; Stop works during a team start).
- Kill switch and timing (server): a stub script that sleeps 60 s; `stopSession` during the team step resolves within ~3 s, the stub's process group is gone and the op ends `done` with `reason: 'stopped'`; logout-all cancels an in-flight team start; shutdown fires the kill before the drain; one pinned sum: step budgets + `waitDone` + team minimum + kill and grace delays <= `CEILING_MS + TEAM_MS`; a `waitDone` timeout runs no team.
- Trust and pre-flight (server): a git error (exit 128) refuses, a missing git does not; a foreign-owned `.herdr-team` entry refuses; a root-owned sticky ancestor passes, a group-writable one fails; a group-writable `PATH` entry turns the feature off with one audit line; a persona file owned by another user fails; a counted team start only after pre-flight passes.
- Script repo: a re-`up` over a v2 state without `selected_roles` still works; `--roles` with `--rename` is refused; a git error and a foreign-owned entry refuse in `ht_resolve_dir`.
- Dialog: Team + a 42-character name or a path with a space shows a form problem and sends nothing.
- Shared: `suggestTeam` table tests for every row, the review override and the labels.
- Web: dialog logic and source checks (no `style=`, test ids, confirm count = workers + lead, greyed unavailable roles, recompute until a chip is touched, Reset, result panel stays open, Solo unchanged).
- e2e (throwaway sessions, a stub script dir with right ownership and modes incl. `lib/` and `templates/`, no real model calls): Team hidden without config; suggestion and confirm count; a team start shows the `team` step and the result panel; a partial failure line; the stub received exactly the canonical argument line; a pre-flight refusal creates no session.
  Optional live check with the real script and a throwaway session (idle agents start without model calls) is a manual item.

## Manual checks for the owner
Starting a real team from the phone (dialog on iPhone, confirm screen, the wait of ~30-60 s), whether the suggestions feel right for your usual jobs (tell me which row to change), the `crew` layout with four roles, the lead's name `<session>.lead` in the intercom list.

## What is left to the builder
Exact JSON field details beyond those given; the dialog texts; how `runLocked` takes its ceiling without weakening the other operations; the count of live agents from the hub tree; the fixed-reason names for audit lines; the order of the script tasks inside the second repo.
