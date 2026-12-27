# herdr-team-setup

> Part of this repository (bundled). Offline tests: `npm run test:team`. The web UI runs a read-only copy made by `scripts/deploy-team-setup.sh`.

Start a [herdr](https://herdr.dev) session for a project with a ready team of pi agents: a **lead** (the controller, you talk to it) plus workers, each with its own model, persona and tool allowlist, unique intercom names, a shared coordination folder and written working guidelines. Two scripts, pick one:

| script | team | tabs |
|---|---|---|
| `herdr-team-full.sh` | lead + up to 10 workers: architect, planner, explorer / backend, frontend, tests, senior / reviewer, secrev, debugger (the web UI's presets pick subsets; `senior` takes over tasks after two failed attempts) | `design` (3 panes), `build` (4 panes: backend, frontend, tests, senior), `verify` (3 panes). 3 panes = one tall on the left, two stacked on the right; 4 = 2x2 |
| `herdr-team-small.sh` | lead + 4 workers: explorer, builder, tests, reviewer | `crew` (2x2) |

Nothing is installed globally. Run the scripts from a clone; they find `lib/` and `templates/` next to themselves. The design contract is `docs/DESIGN.md`.

## Requirements
- `bash` >= 4.4, `jq`, `herdr` >= 0.9.5 on `PATH` (or `HERDR_BIN=/path/to/herdr`), `pi`, the pi-intercom extension.
- The persona files named in the role table, under `~/.pi/agent/agents/` (or `HERDR_TEAM_AGENTS_DIR`): full needs `architect planner explorer backend-developer frontend-developer test-engineer senior-developer code-reviewer security-reviewer debugger`, small needs `explorer backend-developer test-engineer code-reviewer`. A missing one is listed and the script stops before changing anything. The ten personas are bundled in `team-setup/personas/`: `scripts/deploy-team-setup.sh` (web UI) installs each one that is absent (0644, never overwriting yours), or install them by hand in a CLI-only checkout: `cp -n team-setup/personas/*.md ~/.pi/agent/agents/` followed by `chmod 0644 ~/.pi/agent/agents/*.md` (the trust check refuses group-writable files; `-n` keeps files you already have). `up` without `--roles` needs `senior-developer.md`, or pass `--roles` without `senior`. A team started before the `senior` role existed stays a 9-role team and needs no such file.
- Only the `senior-developer` persona is bundled (`personas/senior-developer.md`); write your own for the other roles (any system-prompt markdown) under those names.
- Linux. A systemd user instance is only needed for `--create-session`.
- The model names in the tables below are defaults; change them (see "Adapting") if your pi has other providers.

## Quick start
**A. Inside a session you already have** (for example created in the herdr-webui "new session" dialog, or `herdr --session myproj`): start a pi in a pane of that session in the project directory (this pi is the lead), and let the lead run, through its own bash tool:

```sh
/path/to/herdr-team-setup/herdr-team-small.sh plan     # shows every herdr command, changes nothing
/path/to/herdr-team-setup/herdr-team-small.sh up       # builds the team (about 15 s small, 30 s full)
```

The session comes from `$HERDR_SESSION` (herdr sets it in every pane), the project directory is the pane's cwd. The pane `up` runs in is recorded as the lead pane, but only if an agent (the lead pi) runs in it. That is why `up` must run from the lead pi's own pane (its bash tool): from a plain shell pane `up` still builds the team, but warns that no lead was recorded, and `lead-alias` refuses until you run `up` again from the lead pi (a later `up` skips the running workers and records/refreshes the lead). The lead pi keeps running; the script never starts or stops it in this variant.

**B. From outside, creating a brand-new session:**

```sh
./herdr-team-full.sh up --create-session myproj --dir /abs/path/to/project
herdr session attach myproj        # or open it in the web UI
```

This starts a herdr server (`systemd-run --user ... herdr --session myproj server`, unit `herdr-team-myproj`; fallback `setsid nohup`), creates a workspace in the project directory, starts a pi there as the lead (with the lead guidelines) and then builds the team.

Then, in the lead: read `.herdr-team/lead.md`, fill `.herdr-team/project.md`, and dispatch with `intercom send` to `<session>.<role>`. In variant A name the lead for intercom with `lead-alias` (run from another pane while the lead is idle) or type `/alias <session>.lead` in the lead.

## Commands
`herdr-team-<variant>.sh <command> [options]`

| command | what it does |
|---|---|
| `roles --json` | print the role catalogue of this script as ONE JSON object and exit 0: `{"roles":[{"key","persona","model","thinking","tab","lane","available","access"}],"lead":{"model"}}` (`access` is `read` for a read-only tool list, else `write`), one entry per table role in table order; `lead.model` is the lead's model (the table value, or `HERDR_TEAM_MODEL_LEAD`). `model` is what `up` would use (the table value, or `HERDR_TEAM_MODEL_<ROLE>`); `available` is true when `<agents dir>/<persona>.md` is a regular file (a missing persona is `false`, never an error). It needs only `jq`: no session, no herdr call, no `pi`, nothing on stderr. Any other option, or `roles` without `--json`, is refused. The herdr-webui "start a team" dialog reads it |
| `plan` | same as `up --dry-run`: print every herdr command, change nothing (it only runs read-only queries: `--version`, `status --json`, `session list --json`, `workspace list`, `pane get`, `agent list`, `agent get`) |
| `up` | tabs and panes, then every worker (`herdr agent start <role> --kind pi ...`), one retry each, a failed role does not stop the others, exit code non-zero if any failed. Running roles are skipped, so `up` is repeatable |
| `status` | table role / pane / tab / model / agent state / intercom name |
| `relaunch [role ...]` | quit and restart a worker's pi in the same pane (fresh context; persona, thinking and tools come from the script's role table and the rule files are rendered again; the model is, in order: this run's `--model` / `HERDR_TEAM_MODEL_<ROLE>`, else the model in the team record (below), else the model recorded in `state.json` (by `up --model` or an earlier `relaunch --model`), else the table's. A `--model` given to a successful `relaunch` is recorded in `state.json`, so later relaunches and `status` use it; once the owner has saved a model for that member in the web UI, the record keeps winning and `relaunch` says `the team record still says <model>`). With `--keep` the pi resumes its own conversation (`--session`) instead of starting a new one, and nothing is typed while the pane holds unsent text. Refuses a pane where another agent already runs. Skips a worker that is not idle/done unless `--force`; refuses a pane that is not the one `up` created. Exit detection: the pi prints "To resume this session" or the pane shows a shell prompt, and herdr no longer lists the agent (up to 40 s) |
| `down` | close the panes recorded in `.herdr-team/state.json` that are verifiably the ones `up` created (never the lead pane, never the pane `down` runs in, never a session, never `herdr server stop`); asks, or `--yes`. A failed close, or a recorded pane that is no longer the one `up` created, keeps the state (closed panes are pruned from it), prints a manual `herdr pane close` hint for each such pane and exits non-zero |
| `adopt` | after a herdr restart (none of the recorded terminal ids exists any more): write the new terminal ids into `state.json` for every pane that still is the team's (same pane, tab, folder and agent). What cannot be confirmed yet is remembered and tried again by the next command; nothing is closed or started. `status`, `relaunch`, `down` and the member commands run it first |
| `member-add KEY` | start one member that the team record lists as `joining`, in a tab `more` (`more2`, ...) with fewer than four panes; the built tabs are never split. Prints one JSON line `{"pane","tab"}`. `--init [--lead-pane P]` creates a team around the single running lead pi |
| `member-remove KEY` | quit that member's pi (only when idle or done, never the lead or the calling pane, never over unsent text), close its pane and drop it from `state.json`; already gone counts as success |
| `set-model KEY MODEL` | record the model for the member's next start |
| `lead-alias` | send `/alias <prefix>.lead` to the lead pane RECORDED by `up` (not the pane you call it from; refuses while the lead is working unless `--force`, and when no agent runs in that pane) |

`--dry-run` works for every command that changes something. Commands that change the team hold a lock (`.herdr-team/.lock`); a second one exits 75. `status` never does.

Options: `--session NAME` (default `$HERDR_SESSION`; there is no other fallback), `--create-session NAME --dir PATH`, `--dir PATH` (default: the lead pane's cwd, else `$PWD`), `--prefix NAME`, `--roles A,B,C` (`up` / `plan` only), `--rename ROLE=NEW`, `--model ROLE=MODEL` (ROLE may be `lead`), `--dry-run`, `--yes`, `--force`, `--no-scaffold`, `-h`. `--session` for a session the pane does not belong to works from outside; the workspace used is the focused one. The state remembers the prefix and the renames: later commands adopt the recorded renames when you give no `--rename`, a different `--rename` is refused, and a recorded prefix that is not the session name must be passed again with `--prefix` (the state is never trusted to set the intercom names). A later `up` from the lead pane refreshes the recorded lead terminal id (after a server restart it changes) and stops tracking recorded panes that are no longer ours, warning that old team panes may still be open.

## The team record
The web UI keeps one record per team in `~/.local/share/herdr-webui/teams/<session>/` (role texts in `prompts/<key>.md`). The script reads it, never writes it, and ignores a record that belongs to another folder or prefix. A member listed there wins over the role table (persona, model, thinking, tools), and members the table does not know are managed from it. Without a record the commands behave as before, except that they hold the lock and `lead-alias` no longer types over unsent text.

## Starting a subset of the roles (`--roles`)
`up --roles explorer,backend,tests,reviewer` (or `plan --roles ...`) starts only those roles: a comma list of role names (letters, digits, `. _ -`), no empty element, no duplicate, every name a role of the script's table (`roles --json` lists them), and never together with `--rename` (a team made with `--rename` and no `--roles` keeps working; the refusal is on the command line only). The argument order does not matter: the roles are built in TABLE order. A role that is not selected takes part in nothing: its persona file is not required, it gets no pane, no rename, no name.

- **Layout.** With `--roles` and at most 4 roles, all of them go into ONE tab `crew` (2x2 like the small script: 1 role = one pane, 2 = one right split, 3 = right + down, 4 = right + two downs), whatever tab the table gives them. With more than 4 roles the table's tabs stay (`design`, `build`, `verify`, each at most 4 panes). Without `--roles` nothing changes.
- **`state.json`** gains `selected_roles`: the ORIGINAL role names in table order (also for a plain `up`, where it lists the whole table). A state without it (every older version-2 state) means the variant's full table. The recorded list is untrusted input: 1 to 16 names, each a role of this script's table, no duplicate, else the state is refused.
- **One team per project directory.** A later `up` must select exactly the recorded roles, otherwise it is refused before any herdr call: `state records the team (...); this run selects (...): run 'down' first`. `status`, `relaunch` and `down` work on the recorded roles only (a missing persona of an unselected role is no error), and `status` shows the tab from the state (`crew` for a crew team).

## Naming
Every pi session is named `<prefix>.<role>` (`pi --name`); the prefix is the session name unless `--prefix` is given. The intercom broker is shared by every herdr session on the host, so bare names (`architect`) would collide between projects. The lead is `<prefix>.lead`. herdr agent names are the plain role names (unique inside one herdr session). `--rename backend=api` renames a role for a project (herdr agent name, intercom suffix, state key); the persona stays.

## Roles
Full team (`herdr-team-full.sh`):

| role | persona | default model | thinking | tools | tab |
|---|---|---|---|---|---|
| architect | architect | claude-bridge/claude-opus-5-6 | high | read-only | design |
| planner | planner | claude-bridge/claude-sonnet-5-6 | high | read-only | design |
| explorer | explorer | ollama-cloud/glm-5.3-flash | low | read-only | design |
| backend | backend-developer | ollama-cloud/deepseek-v4.1-flash:1214 | high | all | build |
| frontend | frontend-developer | claude-bridge/claude-sonnet-5-6 | high | all | build |
| tests | test-engineer | ollama-cloud/minimax-m3.1-flash | medium | all | build |
| senior | senior-developer | claude-bridge/claude-sonnet-5-6 | high | all | build |
| reviewer | code-reviewer | claude-bridge/claude-opus-5-6 | high | read-only | verify |
| secrev | security-reviewer | claude-bridge/claude-opus-5-6 | high | read-only | verify |
| debugger | debugger | claude-bridge/claude-sonnet-5-6 | high | all | verify |

Small team (`herdr-team-small.sh`): explorer (`explorer`, glm-5.3-flash, low, read-only), builder (`backend-developer`, deepseek-v4.1-flash:1214, high), tests (`test-engineer`, minimax-m3.1-flash, medium), reviewer (`code-reviewer`, claude-opus-5-6, high, read-only), all in tab `crew`. The lead defaults to `claude-bridge/claude-sonnet-5-6` high (`HERDR_TEAM_MODEL_LEAD` / `--model lead=...`, only used when `--create-session` starts the lead).

"read-only" = `--tools read,grep,find,ls,intercom,hand_in`. An allowlist hides extension tools, so `intercom` (talk to the team) and `hand_in` (close the own task; only where the member extension is installed) must be in it.

## What `up` writes
Into `<dir>/.herdr-team/` (`.herdr-team/` is added to `.git/info/exclude` when `<dir>` is a git repo; no tracked file is touched):

- `team.md`: the rules for every member (names, tasks, one report format, progress, git, safety); appended to every worker's system prompt. Generated: rewritten by every `up` and `relaunch`
- `lead.md`: the lead's extra rules (briefs, three-angle review gate, test gate, asking the owner, never push without being told). Generated the same way
- `project.md`: this project's stack, test commands, file ownership, commit and safety rules. A template the lead fills in; appended to every system prompt; never overwritten
- `board.md`: an optional append-only log
- `state.json` (version 2): every pane `up` created (pane id, terminal id, tab id), role -> pane and the model the role was started with (`roles.<role>.model`; `relaunch` reuses it unless `--model` is given), the lead pane, prefix, variant, renames, `selected_roles` and, after a partly adopted herdr restart, `adopt_pending`; written atomically after every tab/pane/role so an interrupted `up` can be cleaned up with `down`
- `roles.<role>.started` is epoch ms, written just before pi is started in the role's pane (also when the start then fails); the web UI's queue page reads it to warn that a worker was restarted after a brief was sent.

`project.md` and `board.md` are never overwritten, and `--no-scaffold` skips only those two; `team.md`, `lead.md`, `state.json` and the git exclude entry are always written. A team started by an older version keeps its `PROTOCOL.md`, `global-constraints.md` and `lead-guidelines.md` on disk: move what is still true into `project.md`.

## Safety
- A pane exports `HERDR_SESSION`, `HERDR_SOCKET_PATH`, `HERDR_PANE_ID`, `HERDR_TAB_ID`, `HERDR_WORKSPACE_ID`, `HERDR_ENV`; a herdr call from a script inside a pane silently targets THAT session. The scripts run every herdr call with these variables unset and `--session` explicit, and refuse to run without a session instead of falling back.
- Nothing touches a session other than the target. `--create-session` refuses a name that already exists and a systemd unit `herdr-team-<name>` that is already loaded. No `herdr server stop`, no session delete.
- **Pane identity.** herdr ids are sequential per session and restart at `w1:p1` when a session is deleted and recreated under the same name (verified on herdr 0.9.5); the terminal id is random per terminal. A recorded pane counts as ours only if herdr still reports the same terminal id AND tab id for it. `up` reuses, `relaunch` restarts and `down` closes only such panes; anything else is reported as stale and left alone. A server restart also changes the terminal ids, so a state file from before it is stale.
- **state.json is untrusted input.** It supplies ids and the recorded model (used only when it matches the model pattern, else the table's); persona, thinking and tools come from the script's role table. Role keys outside the table, ids that do not match the id patterns, a state of another session or variant, a symlinked `.herdr-team`, and a git repository that tracks `.herdr-team` are all refused.
- **Git hardening.** The repository of a project is untrusted input too. Every git call of the scripts goes through one function that runs `git -c core.fsmonitor=false -c core.hooksPath=/dev/null` (no fsmonitor program, no hooks) with `LC_ALL=C`. Before anything else, `up`, `plan`, `status`, `relaunch`, `down` and `lead-alias` refuse a project where `git ls-files -- .herdr-team` fails for any reason other than "not a git repository" (dubious ownership, a broken repository): the refusal text is fixed, git's own text is never printed. A plain directory that is no repository at all works.
- **Ownership.** `.herdr-team` and every entry directly inside it must belong to the user running the script (a foreign-owned state, protocol or template could steer it); and none of them may be world-writable (`chmod o-w`); a directory that cannot be inspected is refused as well. `HERDR_TEAM_TEST_UID` replaces the uid for this check and exists ONLY as a seam for `tests/test-plan.sh`: never set it in a service environment.
- **The git exclude line** (`.herdr-team/` in `info/exclude`) is written only when the git dir lies inside the project directory (a repository root). For a project that is a subdirectory of a repository, or a worktree whose git dir is elsewhere, `up` prints `skip   git exclude: the git dir lies outside the project` and writes nothing outside the project.
- No `eval`. Session/role names (`^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$`), herdr ids (`^w[0-9A-Za-z]+(:[A-Za-z0-9]+)?$`), models, tool lists and paths are validated before they reach a command; values read back from `state.json` are validated again. The project directory and the agents directory must be plain absolute paths (letters, digits and `._-/@+:=,`), because herdr types the command into the pane's shell.
- Pane ids come from the JSON answers of `tab create` / `pane split` / `workspace create`, never guessed. At most 4 panes per tab (the web UI streams four terminals per tab).
- No secrets are read, printed or written. `plan` executes nothing that changes state.

## Adapting
The role table is the top of each script: one line per role, `role|persona|model|thinking|tools|tab|lane` (the lane text feeds the who-is-who table in `team.md`). The tab column drives the layout: tabs in order of first appearance, panes in table order (max 4 roles per tab, otherwise the script refuses). Edit the lines to change personas, models, tools or lanes, or override per run with `--model role=provider/model` / `HERDR_TEAM_MODEL_<ROLE>` (role upper-cased, non-alphanumerics become `_`) and `--rename`. Persona files are not managed here (except `senior-developer.md`, which `scripts/deploy-team-setup.sh` installs when absent); the scripts only check that they exist. Templates live in `templates/`; `{S}` (prefix), `{ROLES}` (generated table), `{NAMES}` and `{VARIANT}` are replaced when they are rendered.

## Tests
```sh
tests/test-plan.sh               # offline: plan and the state-driven commands (up/status/relaunch/down/lead-alias) against a fake herdr (tests/fakebin), about 30 s
tests/smoke-live.sh small        # live: throwaway session ht-smoke-<random>, 4 idle pi agents, ~1 min, no model calls
tests/smoke-live.sh full         # same with 9 idle agents; run it rarely
```
The smoke test creates its own session, runs `up --create-session`, `status`, a second `up` (everything skipped), `relaunch tests`, `lead-alias`, `down`, stops and deletes only that session and checks for leftovers (session, systemd unit, process, session directory, temp project directory, pi session directory; the session and project directories are asserted to exist before cleanup so the check cannot pass vacuously; pi writes its session directory only once there is a conversation). It cleans up only a session this run created. It unsets `HERDR_*` and never touches another session. `shellcheck` is run by `test-plan.sh` when installed.

## Non-goals
The scripts contain no web UI code (herdr-relay only calls `roles --json` and `up`); no installation into `~/.local/bin`, no management of persona files after the first install (the bundled ones are installed only when absent) or of model routing, no automatic model selection, no edits to a project's tracked files.
