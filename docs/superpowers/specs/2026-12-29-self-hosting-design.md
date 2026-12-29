# Self-hosting release: one provider, Home, honest status

Status: built (v0.6.5).

Goal: (1) a new user gets useful work from a first team with one provider (subscription, API key or local model); (2) every user sees all sessions, what needs attention and host health on a Home page and enters a session in one tap. Existing installs keep their behaviour until the owner opts in.

Marks: V = read in code/docs or measured in a trial, I = inference, U = unknown. Written before the build; where the build or a later decision differs, the decision table at the end wins.

## 1. Decisions
1. One pure resolver, `src/shared/launchmodels.ts`. The browser shows its result and sends exactly that: an exact `provider/id` for the lead and every role. Once a default was chosen, the server refuses a gap and never fills it.
2. Relay default = new `settings.put` key `modelDefault`: `unset` (v0.6.0 behaviour), `pi`, or `model` + ref.
3. pi starts with `--provider P --model ID`, so it cannot route to another provider. The reported model is compared after the start.
4. The existing probe, rows and test are extended. Relay writes only its own blocks in models.json. A key travels only through the stdin helper.
5. No change to role tables, config.json, record.json, templates.json or the saved-preset format.

Deciding factor: the script already takes `--model ROLE=MODEL` for every role and the lead (`team.ts` start, `herdr-team-lib.sh:477-517`).

Rejected
- Server fills missing models (a5 change 1): a team could start with a model the screen did not show.
- A default in config.json: v0.6.0 refuses unknown keys there, and it needs a restart.
- A new key in saved presets: v0.6.0 refuses the whole list.
- Rewriting the role tables to one model: changes existing installs.

## 2. Where choices live
| Level | Stored in |
|---|---|
| 1 Explicit choice | the request; afterwards state.json / team record as today |
| 2 Saved preset override | settings.json `teamPresets[].models` |
| 3 Relay default | settings.json `modelDefault` |
| 4 Pi default | pi's settings.json, read through the probe, never written |

Rollback: v0.6.0 drops `modelDefault` at its next settings write. The owner is then on the role table and must choose again after the next upgrade. Put this in the notes.

## 3. Resolution
| Slot | unset | pi | model |
|---|---|---|---|
| Lead, roles | choice > preset > role table | choice > preset > pi's listed default as exact ref | choice > preset > ref |
| Specialists at start | as today | choice > personal template's model > default | same |
| Member added later | choice > template > pi default (as today) | same order | choice > template > ref |
| Solo | choice > no flag | choice > no flag, "Pi decides at start; expected X" | choice > ref |
| Container | as today | team refused with a reason; Solo uses pi's default inside the container, and the text says so | same |

Rules
- A chosen or saved model that is gone stays in its slot, marked, and blocks Start with "Choose another" / "Use the default" (replaces `skippedModels` in `web/src/teampresets.ts:39-49`).
- `pi` or `model`: a request with a missing model is refused with `why: "model"`, team and Solo. Sign-in and test sessions call the lifecycle directly and are not affected, because the Solo check sits in the message handler.
- `unset`: an unlisted role-table model still starts, with today's warning.
- `default: unknown/unknown` counts as no default.
- Specialists-only team: allow `models: {lead}` with `roles: []` and use it for the lead.
- Before switching away from `unset`, list the saved presets whose open roles would change.

## 4. Launch
1. Every ref is `startable` in a list at most 5 min old.
2. Start with `--provider P --model ID`, split at the first slash: `src/server/herdr/cli.ts` agentStart, lib `:1027` and `:1201`. State and record keep the joined ref. pi can still fuzzy-match inside that provider, so 1 and 3 stay.
3. Compare `pane.reported` for up to 20 s: `same`, `different`, `not_reported`. `different` = error with "Set the model" and "Stop". `not_reported` = "not confirmed", never "ok".

Limit: when herdr itself resumes a pi, Relay does not control the command, and pi may fall back by itself. Relay can only show the difference afterwards.

## 5. Contracts
```ts
// src/shared/launchmodels.ts
type ModelDefault = { mode: "unset" } | { mode: "pi" } | { mode: "model"; ref: string }
type ModelSource = "choice" | "preset" | "template" | "relay" | "pi" | "builtin"
type ModelProblem = "not_listed" | "twin" | "bad_id" | "no_default" | "not_checked"
interface EffectiveModel { key: string; ref?: string; source: ModelSource; problem?: ModelProblem } // key: lead | solo | role | template id
resolveLaunch(input): EffectiveModel[]
splitLaunchRef(ref): { provider: string; id: string } | undefined
interface LaunchedModel { key: string; want: string; got?: string; state: "same" | "different" | "not_reported" }

// src/shared/providers.ts
PROVIDER_FACTS: id -> { name, package?, keyEntry, signIn: "pi" | "program" | "none", billing } // the one table; unknown id: pi's name, neutral mark
type AddressClass = "this_computer" | "network" | "public"
type TestWord = "ok" | "no_answer" | "login" | "model_missing" | "offline" | "no_tools" | "failed"
interface TestMark { model: string; word: TestWord; at: number; ms?: number }
interface ProviderView { id; name; kind: "builtin" | "extension" | "endpoint" | "custom"; owner: "pi" | "relay";
  login: "key" | "subscription" | "none" | "unknown"; listed: number | null; reply?: TestMark; tools?: TestMark; address?: AddressClass }
interface EndpointForm { label; url; api: "openai-completions"; needsKey: boolean; model: string; contextWindow: number }
interface EndpointPreview { hash; id; address: AddressClass; savedUrl; block; othersUnchanged: number; obstacle?: "comments" | "invalid" | "symlink" | "mode" }
interface ProviderRefs { isDefault: boolean; presets: string[]; templates: string[]; sessions: { name; roles: string[] }[] }
```
- `settings.ts`: PUT_TABLE `modelDefault`, default `{mode:"unset"}`, audit the mode only.
- `team.ts`: TeamRequest `+ extraModels?: Record<templateId, ref>` (wins over `extraModel`); TeamResult and the Solo result `+ models?: LaunchedModel[]`. Not persisted.
- `setup.ts`: SETUP_TEAM_PRESETS `+ "pair"`.
- `team.catalog` push `+ access` (already an accepted optional field). Not `thinking`: an old open tab would refuse the list.

| Command | Does |
|---|---|
| `setup.auth`, `setup.signin` | exist; rows become ProviderView; also used from Settings |
| `setup.test` + `kind: "reply" \| "tools"` | same limits and confirm; tools = `relay_check` (M16) |
| `providers.discover {url}` | bounded GET /v1/models, never with a key; on 401 type the model by hand |
| `providers.preview {form}` | writes nothing |
| `providers.connect {hash, confirm, network?}` | writes our block (M14) |
| `providers.refs {id}` | who uses it |
| `providers.detach {id, hash, removeKey?, confirm}` | our block only (M20) |
| `providers.summary` | redacted diagnostics (M22) |
| `POST /api/provider-key {provider, key, replace?, confirm}` | the only place a key travels; 4 KiB; M1-M7 |

Relay's record: `~/.config/herdr-webui/providers.json`, 0600: endpoint ids, origin, label, "key saved by Relay" date, last test marks, detached ids. No secret.
Test words come from a fixed table matched in memory; unmatched = `failed`; the text is never shown.
Unknown extension providers: reply test with extensions loaded, exact provider/model check stays; tool support stays "not verified".
Never send `/login` or a key as a prompt outside the TUI (a4-9).

## 6. Security (lc130-a3)
All 23 MUST accepted, with the lead's three provisional calls. Amendments:
- M8: one more field, `contextWindow` (integer, 1024 to 1000000), required for local endpoints; pi assumes 128000 otherwise.
- M18: Solo with "Pi's default" passes no model, as the task asks. Everything else passes an exact model plus `--provider`.
- M19: no per-session `quotaFailover` switch. The guard returns at once for a provider outside its map (`quota-guard.ts:94-97`). Pin it with a test.
- M10: discovery never sends a key.

## 7. Presets and first choice
- **Pair** = `["reviewer"]` plus the lead; default card for new installs. No script change.
- **Built-in mix**: shown with `pi` or `model`; sets the role-table models as explicit choices; a missing one is marked for repair.
- Step 4 asks once: **Use Pi's default** / **Use this model in Relay**, saved at once. An existing install also sees **Keep the current model mix**, preselected. An old draft's `defaultModel` only pre-fills.

## 8. Slices (one writer per file)
| # | Owner | Content | Files | After |
|---|---|---|---|---|
| T | debugger | trials T1-T3 | a scratch folder | - |
| C | backend | contracts, parsers, resolver, Home's `needs` types | `src/shared/{launchmodels,providers,settings,team,setup,protocol}.ts` + tests | - |
| X | tests | fake pi, fake server, sentinels, Pi home | `tests/e2e/{fakepi,fakeserver,sentinels,pihome}.ts` | C |
| L | debugger | `--provider`, refuse incomplete teams, lead model for specialists-only, extraModels, launch check, personas, lead.md | `src/server/{team,lifecycle}.ts`, new `launchverify.ts`, `herdr/cli.ts`, `team-setup/**` incl. both shell suites | C, T1 |
| P1 | backend | rows, words, tool check, unknown extensions, models.json error, Solo check, `access` in the push | `src/server/{providercheck,modelprobe,modelprobe-ext,setupservice,ws-handler,main}.ts`, new `relaycheck-ext.ts` | C |
| P2 | backend | endpoints, refs, detach, summary | new `src/server/providers/{service,endpoint,modelsfile,registry,refs}.ts`, `ws-handler.ts`, `main.ts`, `backup/*` | P1 |
| P3 | backend | key helper and route; security review | new `src/server/providers/{keylogin,keyhelper}.ts`, `http.ts` | P2, T2 |
| U1 | frontend | launch dialog, Pair, Built-in mix, repair, actual model, member default, agent count and load text, sample task | `web/src/{team,teampresets,memberadd}.ts`, `TeamPicker.tsx`, `NewSessionDialog.tsx`, `setup/{teamlogic.ts,StepTeam.tsx,FirstTeam.tsx,StepVerify.tsx}` | C; live with L |
| U2 | frontend | four intents, provider rows, endpoint form, Settings tab | new `web/src/providers/`, `setup/{StepProviders.tsx,steplogic.ts}`, `settingstabs.ts`, `SettingsPanel.tsx` | U1; live with P1/P2 |
| U3 | frontend | key field | `web/src/providers/` | U2, P3 |
| E | tests | journeys, upgrade and rollback, docs | `tests/e2e/**`, `docs/wiki/**` | L, P2, U2 |

- Frontend: Home slice 1 first (all of `Shell.tsx`), then U1. Nothing here needs `Shell.tsx`.
- `ws-handler.ts` and `main.ts`: backend only, in the order C, `needs`, P1, P2.
- L takes `team.ts`, `lifecycle.ts`, `herdr/cli.ts` from backend and the shell suites from tests: name this in the brief.
- L adds no file to `team-setup/`: the container check wants the exact folder shape (`containerteamcap.ts:18`).
- Persona edits (remove `model:`/`thinking:` in code-reviewer.md and security-reviewer.md) reach new installs only.
- Smallest shippable cut: all except P3 and U3. A key is then saved with `/login` in the sign-in terminal.

## 9. Trials and proof
- **T1** before L: `--provider X --model id` with only an OpenRouter key: an error and no request to OpenRouter. Also ids with slash, tag and `:high`, with and without `--thinking`, and an extension provider. If it fails: check and report only.
- **T2** before P3: a3 section 6; still open: pi's lock held, broken auth.json, the real launcher layout.
- **T3**: herdr-started TUI: which environment pi sees; what a resume does when its model is gone.
- Resolver: one table test over all rows of section 3. Mutation: swap preset and default -> red.
- Launch: removed model refused; other reported model -> `different`; nothing reported -> never "ok".
- Local only: server stopped, cloud sentinel present -> 0 requests to the fake cloud.
- v0.6.0: with `unset`, the `up` arguments equal v0.6.0 (the library adds `--provider` itself); presets byte-identical after upgrade, rollback, upgrade.
- P2: does a v0.6.0 `restore` accept a backup with `providers.json`? If not, leave it out.

## 10. Risks and confidence
| Risk | Likelihood | Answer |
|---|---|---|
| `--provider` differs for extension providers | low-medium | T1 before code |
| A local model answers but works badly as an agent | high | "tool call worked", never "works as an agent" |
| Ollama runs with a smaller context than typed | medium, U | say where to look, claim nothing |
| No report without the model-switch extension | medium | "not confirmed"; a team already selects `quota`, which installs it |
| A pi update changes `login` | medium | tested versions only, else `/login` |
| Rollback puts a one-provider user on the pinned mix | certain on rollback | release notes |

Confidence: storage, resolver, presets high; `--provider` medium-high until T1; endpoint writer high, largest slice; key helper medium until T2.

## Decisions taken while building

| # | Decision | Why | Opus |
|---|---|---|---|
| 1 | Work on branch `selfhost`; nothing pushed, published or deployed | owner's task; overrides the project "main only" rule | - |
| 2 | Upgrade baseline is private tag v0.6.0 (`3cb5f6c9`) | the task's `c6354c4` is the public GitHub commit of the same release | - |
| 3 | `npm run test:team` will also run test-members.sh | DoD relies on it; today it covers test-plan.sh only | - |
| 4 (provisional) | API key entry in the browser only via a stdin helper calling pi's own login, only if the trial passes; only over https or loopback; OAuth logins stay in pi's terminal | Sable lc130-a3 (D1, D2) | yes |
| 5 | Home gets one server push `needs.sub` -> `needs` (counts of open questions and results per session, no text), with optional current work | per-session subscriptions are ruled out by the task and capped at 16 (Ada lc130-a6) | - |
| 6 | Design lc130-design.md accepted: one shared resolver, exact provider/model passed as `--provider P --model ID`, Relay default in settings.json `modelDefault` (`unset` = v0.6.0 behaviour), no record or preset format change | Nova lc130-a2 | yes |
| 7 | Security amendments accepted: local endpoints need a context window; Solo with "Pi's default" passes no model; no per-session failover switch (a test instead) | Nova lc130-a2 | yes |
| 8 | Model-id pattern is not widened in this release; test results persist with a date and read as old after 7 days | rollback safety | yes |
| 9 | An incomplete team request is refused, never filled by the server; the browser fills every slot through the shared resolver | no start on a model the screen did not show (Nova, differing from Kit) | yes |
| 10 | `--provider` adopted (trial T1 passed: nothing sent to another provider). The launch check alone does not prove a login, so the pre-launch check against the listed models stays | Buzz lc130-tr | - |
| 11 | Limit to document: when herdr resumes a pi whose model or login is gone, pi switches provider with one warning line; Relay can only show the difference | Buzz lc130-tr T3 | - |
| 12 | Key helper loads pi only under the "sealed tree" rule (group-write accepted only below an owned 0700 folder; `dirTrusted` itself unchanged); auth.json is read directly, never via listCredentials; a loose or malformed auth.json refuses key entry | Sable lc130-q1 (answer to Buzz's T2) | yes |
| 13 | For a member added later, a built-in template's role-table model counts only while no Relay default is chosen; with `pi` or `model` only a personal template's own model wins (else a one-provider user would get a model they do not have) | lead, from Remy lc130-r1 finding 6 and the design table | - |
| 14 | Home's first build may not block the server: it yields between sessions (measured 9 s in one block for 50 sessions with long histories) | lead, from Pip lc130-r1t | - |
| 15 | The provider status check never refreshes a login (no network call, no rewrite of pi's credentials, no key command from a status view); a stored login reads "saved", only a test the user confirms proves it | lead, reading pi 1.12.0 auth-check.js; a3 S3 (fixes a change in lc130-p1) | - |
| 16 | `--provider` stays on every model; no refusal before start. With no Relay default chosen, the confirm screen names the standard models pi does not list ("Choose one model for all" / "Start anyway"), and the terminal script stops retrying an unknown provider | Nova (Opus 5.6, verified) lc130-q2, accepted | yes |
| 17 | A new install has "Use Pi's default" preselected in setup step 4 and saved on leaving the step, so a one-provider user never lands on the built-in mix by skipping the question. Existing installs keep "current mix" preselected | lead (outcome 1 of the task) | - |
| 18 | A new install (mode pi) cannot start container teams until "Keep the current model mix" is chosen in Settings; the block names that way out. Consequence of 17 plus the design; tell the owner | lead | - |
| 19 | Provider test calls run Claude Code in safe mode (no user hooks, plugins or MCP tools). Sessions unchanged. Note for the owner: with claude-bridge `strictMcpConfig:false`, read-only role sessions may still reach the user's MCP tools (inference, existing behaviour) | Buzz lc130-s1c | - |
| 20 | Accepted: v0.6.0 rejects an unfinished first-run draft that carries the new first choice (only on a rollback in the middle of a first run; finished installs never carry it). Goes into the rollback notes | Ada lc130-u3a, verified against v0.6.0's parser | - |
| 21 | No server check of a provider host against the container allow list; one sentence in the container notice instead (a host mapping would be a guess) | lead, Kit lc130-b1 question | - |
| 22 | Pi's own startup downloads (fd, ripgrep from github.com; pi.dev) are not changed by Relay; documented with how to run fully offline. No model traffic leaves | lead, Buzz lc130-v1 F3 | - |
| 23 | Real pi 1.12.0 local-only journey verified on this machine against a fake server: connect, reply and tool test, Solo and Pair, task handed in, offline without fallback, recovery | Buzz lc130-v1 | - |
| 24 | Key helper verified with the real pi 1.12.0 in a throwaway home: 108 checks, sentinel only in auth.json. pi itself may take a lock older than 10 s from a live holder; pi's own behaviour, not changed | Buzz lc130-v2 | - |
