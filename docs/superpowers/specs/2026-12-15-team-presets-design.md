# Team setup: presets, roles and models (design)

Status: built (v2, after the architect's review of v1: 1 P0, 7 P1, 8 P2 all taken). Replaces the
three-question team picker of the New session dialog.

## Problem

The Team section asks three questions (what is the job, what does it touch, how long), runs a rules engine
(`src/shared/teamsuggest.ts`) and proposes roles with a reason each. A user who stacks a team knows what they
want: this is more ceremony than help. The models are also fixed per role by the script table; the browser cannot
change them.

## Goal

1. Pick a **preset** (Small, Medium, Full; Solo is the existing toggle) in one tap.
2. Then change **which roles** run and **which model** each runs on (the lead too), independently of each other.
3. No job, touch or length questions, no suggestion text.

Non-goals: saving custom teams, per-task settings, changing the thinking level, a model list read from pi's
internals, a `teamModels` config key (add it when someone needs it).

## Presets

The lead is Claude Sonnet 5.5 unless changed. Models are the script defaults.

| Preset | Workers (default model) |
|---|---|
| **Small** | main developer (`ollama-cloud/glm-5.3-flash`), senior developer (`claude-bridge/claude-sonnet-5-5`), tester (`ollama-cloud/minimax-m3.1-flash`), reviewer (`claude-bridge/claude-opus-5-5`) |
| **Medium** | Small + frontend developer (`claude-bridge/claude-sonnet-5-5`) + security reviewer (`claude-bridge/claude-opus-5-5`) |
| **Full** | the nine roles of today, unchanged (architect, planner, explorer, backend, frontend, tests, reviewer, secrev, debugger); **no senior** (an explicit key list; the user can still tick senior) |

- Role keys on the wire and in the script stay as they are. The dialog shows friendly labels from a small map in
  `web/src/team.ts`: `backend` = Main developer, `tests` = Tester, `senior` = Senior developer, `reviewer` =
  Reviewer, `secrev` = Security reviewer, `frontend` = Frontend developer; others show their key.
- Medium has no planner: the lead (Sonnet) plans.
- The tester can be switched to `ollama-cloud/deepseek-v4.1-flash` in its model menu.
- A role the server cannot offer (persona file missing) is skipped by a preset and shown disabled with "not
  available on this server"; the dialog says what a preset skipped. `presetOf` compares the state against the preset
  **minus the unavailable roles** plus default models, so a server without `senior` still shows "Small" for the rest.

## The senior developer and escalation

- New script role `senior` in `team-setup/herdr-team-full.sh`: persona `senior-developer`, model
  `claude-bridge/claude-sonnet-5-5`, thinking `high`, all tools, lane "takes over tasks the main developer could not
  finish; fixes root causes".
- Persona file `senior-developer.md` ships as `team-setup/personas/senior-developer.md` with the same front matter
  fields as the other personas (name, description, tools: pi-subagents also loads it as an agent). Personas live in
  the user's `~/.pi/agent/agents/`, **not** in the script's install dir: `scripts/deploy-team-setup.sh` installs it
  with `install -m 0644` into that directory **only if the file is absent** (never overwriting the user's edits).
  Mode 0644 matters: the persona trust check refuses a group-writable file. The container path already copies
  `~/.pi/agent/agents` when the container home is built.
- Escalation is **text in the protocol** (`team-setup/templates/protocol.md` (the per-worker protocol) and `lead-guidelines.md`): after
  **two failed attempts at the same task** (tests still red, or the reviewer rejected it twice) the main developer or
  the frontend developer sends the task to `<prefix>.senior` over intercom with what was tried and the error, and
  tells the lead; the senior takes it over and reports to the lead; no further escalation. With no senior in the team
  they tell the lead. The existing sentence in `lead-guidelines.md` (~l.36, "escalate once to a stronger model") is
  **replaced** by the senior-first rule, with the old stronger-model sentence kept as the fallback when there is no senior.
- Why Sonnet 5.5 for the senior: a strong coder from a different family than GLM, proven here, cheaper than Opus
  (which stays with the reviewer). `kimi-k3.1-pro` is in the menu as the Claude-free option.

## UI (Team section of `NewSessionDialog`)

- Solo / Team toggle stays. With Team: a preset chip row (Small, Medium, Full; `aria-pressed`). A status text next
  to it says "Custom" once the state equals no preset (text, not a button).
- Below: the **lead row** (always on, model menu only) and **one row per catalogue role**: a checkbox with the label
  and the lane as a muted second line, and a **model menu** (`<select>`, `aria-label="Model for <label>"`, options as
  text, the role's default first and marked "default"; disabled while the role is unchecked). The row has
  `min-height: var(--tap)`; the dialog body scrolls; on a phone label above menu, one row each.
- A preset sets the checkboxes and resets every model to its default; later edits keep the rest.
- Model menus (and the lead menu) show **only when the server's catalogue answer carries `models`** (feature
  detection; an old server never sends it, so the new client never sends `models` to it).
- The confirm screen keeps its shape and lists every chosen role **with its model**, the lead included; the model
  tally uses the chosen models.
- "Use this path" re-send and the submit path carry `models` as well as `roles`.
- Memory only, as today; catalogue text rendered as text nodes.
- Removed: the three question groups, `team-label`, `team-reset`, reasons, the roles fold, `Job`/`Touch`/`Length`,
  `teamsuggest.ts` + test, the suggestion state and `sizeLabel`. Added test ids `team-preset-small|medium|full`,
  `team-model-<key>`, `team-model-lead`, `team-status`; `team-picker` and `team-role-<key>` stay.
- Files touched by the removal (from the review): `web/src/TeamPicker.tsx`, `web/src/team.ts`,
  `src/shared/teamsuggest.ts` (+ test), `web/src/teampicker.test.ts`, `web/src/paneheader.test.ts` (fold CSS
  pins), `web/src/app.css` (fold/question rules), `tests/e2e/harness.ts` (fold helper), `tests/e2e/team.test.ts`,
  `scripts/shoot-docs.mts` (waits for "Suggested: …"; the docs screenshots must be retaken), the README rules text.

## Wire protocol

- `session.new` `team`: `{ roles: string[]; models?: Record<string, string> }`. The parser accepts the keys `roles`
  and optionally `models`. `models`: at most 17 entries (16 roles + the lead); a key is `lead` or one of the picked `roles` (anything
  else refuses the whole message); a value matches `TEAM_MODEL_RE`. Only **deviations from the catalogue default**
  are sent.
- `TEAM_MAX_ROLES` becomes **16** (the catalogue cap, the script cap, `EXEC_ROLES_RE`), and `validTeamResult` uses
  the constant instead of 9 (Full + senior = 10 roles; today a 10th would turn into a bare `bad_request`).
- Server, in `prepare` (before the start budget is taken and before any unit exists, like every `TeamWhy`): every
  value must be in the **built-in allowed list** or be that role's / the lead's catalogue default, else the whole start
  is refused with new `TeamWhy` `"model"` (the web refusal text gets a line). The validated models are carried through
  `prepare` → `teamReq` → `start` → the run args → the audit (today `lifecycle.ts` rebuilds `teamReq = { roles }` and
  would drop them).
- Built-in allowed list: `claude-bridge/claude-sonnet-5-5`, `claude-bridge/claude-opus-5-5`,
  `ollama-cloud/glm-5.3-flash`, `ollama-cloud/glm-5.3`, `ollama-cloud/minimax-m3.1-flash`,
  `ollama-cloud/deepseek-v4.1-flash`, `ollama-cloud/kimi-k3.1-pro`, `radius/glm-5.3-flash`, `radius/glm-5.3`,
  `radius/deepseek-v4.1-flash`, `radius/kimi-k3.1-pro`. [call] built in, no config key (a config key would also
  break a rollback to an older server, which refuses unknown config keys).
- `team.catalog` answer: `{ t: "team.catalog"; roles: TeamRole[] | null; models?: string[]; lead?: string }`.
- Script run: `up --session … --dir … --roles a,b,c` + one `--model ROLE=MODEL` per override (argv elements, no shell;
  role keys are lowercase alphanumeric and ids cannot contain `=`, `,`, spaces or a leading `-`, so nothing can
  smuggle an option or another role; the script's `--model` validation is the second line).
- Audit: existing `roles` field, plus `models` as `role=model` pairs (ids only, at most 17).

### The lead model (review P0)

The web path starts the lead itself (`lifecycle.ts` → `cli.agentStart(…, "<name>.lead")`; the tail is only `--name`),
and the script runs `up` without `--create-session`, so `--model lead=…` would validate and be ignored; the web lead
today runs pi's default model. Fix: `agentStart` gets an optional lead model and adds `--model <id>` to the tail
(checked against `TEAM_MODEL_RE` in `cli.ts` before the spawn). `lifecycle.ts` passes `teamReq.models.lead` or else
the catalogue's lead default, on the host and the container (reach) path. **This changes the lead model of every
team start to the catalogue's lead default (Sonnet 5.5, which is also pi's default model here).** A Solo start is
unchanged (no `--model`).

### Script and catalogue

- `roles --json` gets `"lead": { "model": "<HT_LEAD_MODEL>" }`. The server parser treats `lead` as **optional**
  (present = exactly `{model}` with `TEAM_MODEL_RE`; any other extra key still rejects the answer). An old script
  (no `lead`, no `senior`) keeps working: the lead menu is hidden, `senior` is "not available".
- `state.json` stores each role's chosen model at `up` time and `relaunch` uses it unless `--model` is given (today it
  rebuilds from the table, so a relaunch would silently revert a changed model; `lead-guidelines.md` promises "same
  model"). Test with a dry-run plan line.
- **Deploy order** (docs): update and restart the server first, then run `scripts/deploy-team-setup.sh`.

### Container teams (review P1-3)

The container exec contract is fixed (exactly 9 argv tokens, `team-run.sh` takes 4 positional args, baked into the
image). v1: **a container team with any model deviation is refused** with `why: "model"` and the UI says "Models
can't be changed for container teams yet"; presets with their default models work unchanged. [call] the 5th
positional arg plus an image rebuild is a follow-up if wanted. Overrides are never dropped silently.

## Security notes

- Browser strings: role keys and model ids pass the patterns, then the allowlist, before any process starts; they
  reach argv as single elements. No new route; the ask stays on the authenticated WebSocket.
- `lane`, `model` and labels are rendered as text nodes.
- The persona file is installed `0644`, only if absent, owned by the user; the existing trust check stays.

## Tests

Pure: `presetOf` (incl. unavailable roles skipped), preset apply, model reset, deviation building, labels,
`confirmView` with chosen models. Protocol: `models` parse refuses a key outside `roles`, a bad id, >17 entries,
extra team keys; `TEAM_MAX_ROLES` 16 and `validTeamResult` with 10. Server: allowlist refusal `model` before any
budget/unit, argv has `--model role=model` per override and nothing else, lead model reaches `agentStart`, models
survive `prepare` → run, a request without `models` is unchanged byte for byte, container team with a deviation is
refused, audit pairs. Script: catalogue has `senior` and `lead`, `up` and `relaunch` dry-run plan lines with models.
Parser: old catalogue without `lead` still accepted. e2e: presets fill the rows, a model change shows on the confirm
screen and reaches the dry-run/stub team start, Full + senior at 390 px has no overflow, Solo unchanged.

## Docs

`docs/wiki/New-sessions-and-teams.md` (presets, rows, models, escalation, deploy order), README line, Security-model
(the model allowlist, the lead model), Known limits, retaken screenshots.

## Known limits

- The menu lists built-in ids; pi may not know every one (the worker then fails to start and the result panel names
  the role). A new model needs a code change until a config key exists.
- Escalation is a convention in the protocol text, not enforced.
- The thinking level of a role cannot be changed in the dialog.
- Container teams cannot change models in v1.
- The four-role `herdr-team-small.sh` (explorer + builder + tests + reviewer) stays untouched for command-line use.
