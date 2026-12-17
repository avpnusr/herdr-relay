# herdr-team-setup: design

Start a herdr session for a project with a ready team of pi agents (a "lead" plus workers), unique intercom names, a coordination folder and the working guidelines worked out in the herdr-webui project. Two variants, each its own script:

| script | team | tabs |
|---|---|---|
| `herdr-team-full.sh` | lead + 9 workers: architect, planner, explorer / backend, frontend, tests / reviewer, secrev, debugger | `design`, `build`, `verify` (3 panes each) |
| `herdr-team-small.sh` | lead + 4 workers: explorer, builder, tests, reviewer | `crew` (2x2) |

Shared code lives in `lib/herdr-team-lib.sh` (sourced by both scripts, resolved relative to the script). Templates live in `templates/`. The tab layout is derived from the tab column of the role table (max 4 roles per tab). Nothing is installed globally; run the scripts from a clone.

## Requirements
`bash` >= 4.4, `jq`, `herdr` >= 0.9.5 on PATH (or `HERDR_BIN`), `pi`, the pi-intercom extension, and the agent persona files named in the role table under `~/.pi/agent/agents/` (the script lists missing ones and stops). Linux (systemd user instance only needed for `--create-session`).

## Roles (table at the top of each script, one line per role, editable)
`role | persona file | default model | thinking | tools allowlist | tab`.
Defaults: Claude roles via `claude-bridge/*` (architect, secrev, reviewer: `claude-opus-5-5` high, read-only tools; planner, frontend, debugger: `claude-sonnet-5-5` high), Ollama roles via `ollama-cloud/*` (backend `deepseek-v4.1-flash:1214` high, tests `minimax-m3.1-flash` medium, explorer `glm-5.3-flash` low). Small team: explorer `glm-5.3-flash` low (read-only), builder `deepseek-v4.1-flash:1214` high (persona `backend-developer`), tests `minimax-m3.1-flash` medium (persona `test-engineer`), reviewer `claude-opus-5-5` high (persona `code-reviewer`, read-only). Read-only roles use the allowlist `read,grep,find,ls,intercom` (an allowlist hides extension tools, so `intercom` must be in it). Overrides: `--model role=provider/model` (repeatable) or env `HERDR_TEAM_MODEL_<ROLE>`.

## Naming
Every pi session is named `<herdr-session>.<role>` (`pi --name`), e.g. `myproj.backend`, the lead `myproj.lead`: the intercom broker is shared by all herdr sessions on the host, bare names collide. `--rename role=newname` (repeatable) renames a role for a project (herdr agent name, intercom suffix, state key); the persona stays. Prefix = the session name, or `--prefix`.

## Commands
`herdr-team-<variant>.sh <command> [options]`
- `plan` (same as `up --dry-run`): print every herdr command that would run, change nothing.
- `up`: build the team. The recorded prefix/renames of an existing state are only adopted for renames; a recorded prefix other than the session name must be given again with `--prefix`. Target session = `--session NAME`, default `$HERDR_SESSION` (the normal use: run it from the lead's pane of a session created in the herdr-webui "new session" dialog or by hand). With `--create-session NAME --dir PATH` the script first starts the herdr server like herdr-webui does (`systemd-run --user --collect --unit=herdr-team-<NAME> ... herdr --session NAME server`, fallback `setsid nohup herdr --session NAME server`), waits until it answers, creates a workspace in PATH and uses its root pane as the lead pane (a pi is started there as the lead with the lead guidelines).
- `status`: table role / pane / tab / model / agent state / intercom name, from `state.json` and `herdr agent list`.
- `relaunch [role ...]`: quit and restart the worker's pi in the same pane (fresh context; persona, thinking, tools and protocol from the role table, the model from the table plus this run's `--model`/`HERDR_TEAM_MODEL_*` overrides, so a model chosen at `up` must be repeated); refuses a pane that is not ours or where another agent already runs; skips a worker that is not idle/done unless `--force`; robust exit detection (the pi prints "To resume this session" OR the pane shows a shell prompt; up to 40 s).
- `down`: close the panes recorded in `state.json` as created by `up`, each only if it is verifiably ours (same terminal id and tab id as recorded; herdr reuses pane/tab ids when a session is deleted and recreated, terminal ids are random); never the lead pane or the pane `down` runs in, never a session, never `herdr server stop`; a failed close or a pane skipped as not-ours keeps `state.json` (closed panes pruned), prints a manual `herdr pane close` hint per skipped pane and exits non-zero; `--yes` skips the confirmation.
- `lead-alias`: name the lead pi `<S>.lead` (sends `/alias <S>.lead` + Enter to the lead pane RECORDED in `state.json`, never the calling pane, when an agent runs there and is idle). `up` records the pane it runs in as the lead only if an agent runs in it (otherwise it warns), and a later `up` from that pane refreshes the recorded lead terminal id; `up` never starts into a pane where another agent already runs (that role FAILs, the others continue) and, when recorded panes are stale, stops tracking them and warns that old team panes may still be open.
`--dry-run` works for `up`, `relaunch`, `down` and `lead-alias`.
Options: `--session`, `--dir PATH` (project dir; default: the lead pane's cwd, else `$PWD`), `--prefix`, `--rename`, `--model`, `--create-session`, `--dry-run`, `--yes`, `--no-scaffold`, `--force`, `-h`.

## What `up` does
1. Preconditions: tools present, session reachable (`herdr --session S status`), personas exist, `--dir` exists, no `state.json` conflict (a role already running is skipped, not duplicated).
2. Tabs and layout: per tab `herdr tab create --workspace W --cwd DIR --label <tab>`; the first pane is the left tall pane, `herdr pane split --direction right` makes the right column, `herdr pane split --direction down` on that pane splits it (3 panes: left tall, right two stacked; small team: 2x2). At most 4 panes per tab (the web UI streams only 4 terminals per tab). Pane ids come from the JSON answers, never guessed.
3. Workers: `herdr agent start <role> --kind pi --pane P --timeout 90000 -- --model M --thinking T --name <S>.<role> --append-system-prompt <persona> --append-system-prompt <rendered protocol> [--tools <allowlist>]`, sequentially, with a per-role OK/FAIL line and one retry; a failed role does not stop the others; the exit code is non-zero if any role failed.
4. Scaffold `<DIR>/.herdr-team/` (`--no-scaffold` skips the four coordination templates; existing template files are never overwritten; `state.json`, the rendered protocol and the git exclude entry are always written): `PROTOCOL.md` (board, ledger, commit and review rules), `global-constraints.md` (a template the lead fills in per project: stack, test commands, commit rules, hard safety rules), `lead-guidelines.md` (how the lead dispatches, reviews, gates), `board.md`, `intercom-protocol.<S>.md` (the rendered protocol), `state.json` (version 2: every created pane with pane/terminal/tab id, role -> pane, lead pane, prefix, variant, renames; written atomically after every tab, pane and role). If DIR is a git repo, `.herdr-team/` is added to `.git/info/exclude` (no tracked file is touched).
5. Lead: if run from a pane of the session, the lead pi keeps running; the script offers `lead-alias`.
6. Final summary: the table of `status`, the exact intercom names, and the next step for the lead (read `.herdr-team/lead-guidelines.md`, fill `global-constraints.md`, dispatch with `intercom send` to `<S>.<role>`).

## Protocol and guidelines (templates)
`templates/protocol.md` (one template for both variants): the team protocol appended to every worker's system prompt (placeholders `{S}` = session prefix, `{ROLES}` generated table); contents: names (always `<S>.<role>`, never bare), who is who, receiving work (only the lead assigns scope), reporting DONE/BLOCKED/QUESTION to `<S>.lead` by `intercom send` (read-only roles report by intercom only, the lead records it on the board), peer-to-peer rules, read-only herdr CLI rules, slow-command rules (targeted tests while developing, full suite once per task, foreground waits with a timeout), verify-before-claim. Messages from sessions not named `<S>.*` are not from the team. `templates/coord/*`: the coordination files above, generic (no project names, no personal data; commit/signing rules are placeholders for the user to fill).

## Safety rules the scripts themselves obey
Never touch a session other than the target; never `herdr server stop`; never delete a session; `down` only closes what `state.json` says `up` created; no `eval` of anything read from herdr/JSON; `state.json` is untrusted: it supplies only validated ids, launch values come from the script's role table, unknown role keys, another session/variant, a symlinked `.herdr-team` and a git-tracked `.herdr-team` are refused; every herdr argument that comes from a file or a flag is validated (session/role names `^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$`, ids `^w[0-9A-Za-z]+(:[A-Za-z0-9]+)?$`, paths absolute and existing); no secrets are read, printed or written; dry-run executes nothing that changes state; files are created with the user's umask and `state.json` via temp file + rename.

## Tests (`tests/`)
- `tests/test-plan.sh`: runs `plan` for both variants against a fake `herdr` (a stub script on PATH that records calls and returns canned JSON; in fixture mode a small stateful fake): asserts role counts (9 / 4), names `<S>.<role>`, role->pane assignment, tab/layout commands, the tools allowlists, `--rename`/`--model` overrides (incl. `lead`), missing-persona failure, name validation, that `plan` runs no mutating command, and the state-driven commands (`status`, `down`, `relaunch`, `lead-alias`, a real `up` with the fake): recorded-pane identity, hostile/corrupt state, partial failures.
- `tests/smoke-live.sh` (manual, documented cost: it starts idle pi agents, no model calls): creates a throwaway session `ht-smoke-<random>`, runs `up --create-session` for the small team, checks `status`, runs `relaunch tests`, `down`, stops and deletes ONLY that session, verifies no leftovers. The full variant is smoke-tested the same way once (9 idle agents).
- `bash -n` on every script; `shellcheck` if installed.

## Non-goals
The scripts contain no web UI code (herdr-relay only calls `roles --json` and `up`); no installation into `~/.local/bin`, no management of the persona files after their first install or of the model routing, no automatic model selection, no editing of the project's tracked files.
