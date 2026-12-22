# Coordination protocol (read fully before every task; re-read OWNERSHIP before touching any file)

Team `{S}` ({VARIANT} variant). Everyone works in ONE working tree of the project; the lead names the branch below. Parallel workers: conflicts are prevented by file ownership, path-limited commits and the board.
The lead fills the placeholders marked `<fill in>` once per project (they are the project's rules, not the template's).

Project: <fill in: name, repository path, branch>
Plan / spec: <fill in: paths>

## Lanes
Intercom names are `{S}.<role>`.
{ROLES}

## OWNERSHIP (one writer per path)
<fill in: one line per worker, e.g. `backend: src/server/**`, `tests: tests/**`, `lead only: package.json, lockfiles, README, .herdr-team/**`>
- Need a file you do not own, a new dependency, or an interface change someone consumes? Do NOT edit: post a REQUEST on the board and message the owner; work on something else meanwhile.

## Git rules (shared index!)
- Never: `git add -A`, `git add .`, `git commit -a`, `git stash`, `git reset`, `git checkout -- ...`, `git rebase`, `git merge`, `git push`, `git clean`, `git restore`.
- One command, explicit paths: `git add <your paths> && git commit -m "<message>" -- <your paths>`.
- Commit message format, trailer and signing: <fill in: e.g. subject style, task tag, a co-author trailer, signed or not; never bypass hooks or signing>
- Workers never push; the lead pushes after review, when the user says so.
- `index.lock`: wait 2 s, retry up to 10 times; never delete the lock. Before committing run `git status --short` and commit only files you own. Other people's uncommitted files are theirs.
- Run tests for your own area only while others are mid-edit; a failing test in someone else's file is reported on the board, not fixed. ALWAYS run tests under `timeout`. Tests must leave no processes or temp dirs behind.

## The board: `.herdr-team/board.md` (append-only)
Read-only roles (only `read, grep, find, ls, intercom`) cannot write: they report by `intercom send` to `{S}.lead` and the lead records it here.
- Append ONE entry: `printf '%s\n' "[HH:MM] <from> -> <to|all> | <KIND> | <text, max 5 lines>" >> .herdr-team/board.md`; KIND = FACT | REQUEST | ANSWER | DONE | BLOCKED | INTERFACE.
- Read the whole board (roles with a shell) before each task, before touching anything at the edge of your lane, when you finish a task, and at least every 10 minutes. Entries to you or `all` must be acted on.
- Direct ping only when someone must act soon: `intercom send` to `{S}.<role>` (one line). The lead is always told with `intercom send` to `{S}.lead` (DONE / BLOCKED / QUESTION).
- Interfaces are fixed by the plan; to deviate post INTERFACE BEFORE committing and ping the consumers.

## Rules for every worker
- Test first where practical: a failing test, run it, implement, run, commit. Output pristine.
- Do not dispatch subagents of your own; do not review your own work for the lead (write a report).
- Detailed report (roles that can write files; read-only roles put the findings in the intercom message): `.herdr-team/reports/<task>-report.md` (what you built, tests + command + output, files changed, concerns). The final chat message is at most 12 lines: Status (DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT), commits, one-line test result, concerns, report path.
- Never touch herdr sessions other than the team's own. Scripts and tests that call herdr unset `HERDR_SESSION`, `HERDR_SOCKET_PATH`, `HERDR_PANE_ID`, `HERDR_TAB_ID`, `HERDR_WORKSPACE_ID`, `HERDR_ENV` and pass an explicit `--session <throwaway>` (a pane exports them and herdr would silently target the real session).
- Never print, log or store secrets. If plan and spec disagree, the spec wins; post it on the board.
- Workers with a shell report progress with `herdr-queue progress <task> <done>/<total> "<stage>"` and only counts they really measured, never a guess. Read-only roles report no progress.
