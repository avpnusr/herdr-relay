# Web first-run setup wizard: design (w99197bf0)

By the architect, 2026-12-28; security review and P0 probes added at the end. Where sections disagree, the later one wins.

Status: built (v0.5.1).

DESIGN 1/6 w99197bf0-design (read from code, nothing run; ASSUMED = slice P0 must prove it)

## A. Approaches
1. **Small gate, then the normal app (pick).** Without a login token the service serves one screen: enter the one-time code, get the login token. Then the normal server starts in the same process and the wizard is an ordinary logged-in page.
2. Whole wizard in a separate setup-mode server. Needs a second login, second API, and models, teams and terminals are missing there (all need the full server). Settings > Setup would need a second path.
3. Browser front end that drives `deploy/setup.sh` text prompts. Little new code, but no Back, no resume, poor checks.
Deciding factor: 1 reuses login, Origin/Host checks, ws, models.list, team catalogue and New session unchanged, and first run = rerun. I would change my mind if the owner wants no login token before the Review step.

**Changes to your starting points**
- 2: setup mode serves only the unlock screen, not the wizard.
- 3: extended. Checks and the plan also run outside the service: the unit has NoNewPrivileges, a narrow PATH and a 1G limit, so checks inside it could differ from the apply.
- 4: kept; the login is typed into pi's own `/login` in a normal session.

## B1. Bootstrap: `deploy/setup.sh web`
New door command (lock as for install). Needs a terminal; without one it refuses (agents keep `install --yes --token-file`).
1. Existing preflight. Still blocking: Linux, no root, HOME, node, npm, systemd user manager. **Not blocking: herdr, pi, jq** (the browser handles them).
2. Core steps as today: dirs, `npm ci --ignore-scripts`, release build and switch, config, unit, enable --now. No linger.
3. Config only when absent: `herdrBin` if found, `cookieSecure:false`, `sessionPath` = trusted entries of this terminal's PATH. Reason: the unit's PATH is narrow, and only the terminal knows where pi lives.
4. Writes `~/.config/herdr-webui/setup.code` (0600: scrypt hash + expiry, 60 min) and `~/.local/share/herdr-webui/setup/draft.json`; records core in install.json.
5. Prints the URL and the code (20 characters, 100 bits, groups of 5), on the terminal only.
- Run again without a token: new code, no rebuild. With a token: prints the URL and "Settings > Setup".
- `web --origin https://...`: also writes allowedOrigins and cookieSecure:true, for a proxy or Tailscale already running on this machine.
- `web --local`: way back in after a bad network change: host 127.0.0.1, allowExternalBind false, cookieSecure false, restart.
- `deploy/install.sh:36` accepts `setup.code` in place of `token.hash`.

**Remote first run.** The bind stays loopback. Either
(a) `ssh -L 8787:127.0.0.1:8787 user@server`, then http://127.0.0.1:8787. The local port must equal the server port, because the Host check includes it. The bootstrap prints this line.
(b) `web --origin ...` as above.

## B2. The gate (new `src/server/setupgate.ts`)
In `serve()` (main.ts:91): no token.hash and no setup.code = die as today. No token.hash but setup.code = load config, run the gate on the same host/port, wait, close it, continue with the normal start. No restart.
- Routes: static files; `GET /api/setup` -> `{mode:"gate", expired}`; `POST /api/setup/claim {code}` -> `{token}`; `POST /api/setup/confirm {code, token}` -> 200. `/ws` and every other /api = 404. The normal server answers `/api/setup` with 404, so the client knows which screen to show.
- Claim makes a token in memory and returns it. **Nothing is written until confirm**, so a lost answer or a reload only means claiming again (a new token replaces the old one).
- Confirm needs the code plus the last issued token. It writes token.hash (create-only link, as initToken does), deletes setup.code and answers. The page then logs in through the normal `/api/login` with the token still in form state.
- Same protections as http.ts: Host list, exact Origin on POST, JSON only, 4 KiB body, security headers, secret-looking query refused, LoginLimiter per address and global. Audit: `setup_claim_failed`, `setup_claimed`, `setup_done`; never code or token.
- Ends by: confirm; or token.hash appearing (`main.ts init` in a terminal). Expired code: the screen says to run `deploy/setup.sh web` again. setup.code is re-read on each claim, so no restart.
- Screen: code field, then the token once with Copy and "I saved it" (enables Continue).

DESIGN 2/6 w99197bf0-design

## B3. Three parts and their boundary
- **Engine** (`src/server/setup/wizard.ts`): checks, plan, apply, fixes. Runs as a child process through the door; reuses FEATURES, buildPlan, applyPlan, applyConfig, verify.
- **Service** (`src/server/setupservice.ts`): keeps the draft, starts the engine, reads job progress, provider checks and model test. No setup logic.
- **Page** (`web/src/setup/`): renders what the engine reports.
Contract: `src/shared/setup.ts`, import-free, strict parsers both ways (add it to the allowlist in setup/imports.test.ts).

**Running the engine.** Always the door next to the running code (realpath of the server's root), so code and engine are the same version:
`systemd-run --user --collect --quiet --unit=herdr-webui-setup-<8 hex> --setenv=PATH=<sessionPath> --setenv=HERDR_WEBUI_CONFIG=... /bin/bash <root>/deploy/setup.sh wizard-<op> --request <file>`
- `wizard-check`, `wizard-plan`: no lock, add `--pipe --wait`, one JSON line on stdout (max 256 KiB), 60 s.
- `wizard-apply`, `wizard-fix`: the door takes the existing flock; no pipe; progress goes to a file. The unit is outside the service's cgroup, so it survives the restart. A terminal run at the same time is refused by the same lock, and the page says so.
- Request file: 0600, strict v:1, in `~/.local/share/herdr-webui/setup/`.

**Release has no .git** (blocks `team` today): a release is a `git archive` of one commit, so `scripts/deploy-team-setup.sh` may, without .git but with a valid release.json, copy the same fixed list of paths from the release and write that commit into DEPLOYED_FROM. `team.ts` accepts the same case. A git checkout behaves as today, dirty check included.

**Draft** `setup/draft.json` (0600, 64 KiB, strict): `{v, rev, step, finished?, features, answers}`. Only choices and paths; **never** consents, tokens or keys. A save with an old `rev` is refused (two browsers). Nothing in browser storage.

**ws messages** (logged-in ws, ws-handler passes `setup.*` on):
`setup.get`, `setup.save {rev, step, features, answers}`, `setup.check`, `setup.plan`, `setup.apply {plan, consent[]}`, `setup.fix {id}`, `setup.job`, `setup.auth {providers[]}`, `setup.test {model}`, `setup.finish`.
Answers: `setup.state`, `setup.check`, `setup.plan`, `setup.job`, `setup.auth`, `setup.test`, `setup.error {code}`.
One engine run at a time.

## B4. Plan and apply
1. **Plan.** buildPlan with a preview prompt that takes the draft's answers and collects the consents needed instead of refusing. Returns: steps in plain words, exact commands behind "Details", each config key old -> new, the consents with their existing risk texts, dropped features with the reason, "restart needed", and a sha256 over the canonical plan.
2. **Apply.** The service sends the answers it planned with (kept in memory, not re-read from the draft), the hash and the ticked consents. The engine plans again; another hash = "Something changed, review again", nothing written. The normal scriptedPrompt enforces every consent.
3. **Order.** applyPlan (all config in one write, with backup) -> install.json -> restart only if config.json changed -> verify -> result.
4. **Restart.** Refused while a host team start runs in the service's cgroup (existing hostTeamStarts); the page offers Retry.
5. **Progress** `setup/job.json`, atomic: `{v, id, op, state: running|done|failed|rolled_back, steps[{label, state, why?}], startedAt, endedAt?, report}`. New optional `ctx.onStep` hook in the orchestrator. Never raw command output. The page asks once per second, only while a job runs; after the restart the ws reconnects by itself and the file is still there.
6. **Rollback.** Service not healthy after the restart: restore the config backup (or remove the file if there was none), reset-failed, restart, verify, state `rolled_back` with the reason. Installed extensions and images stay (harmless; the report names them).
7. **Interrupted.** `running` but the unit is gone = "Interrupted", with Retry (steps are repeatable) and, if config.json was written, "Restore the previous configuration". The kernel frees the lock.

DESIGN 3/6 w99197bf0-design

## B5. The eight steps
Every step: Back / Next / "Save and close"; progress "Step 3 of 8". Each check is one of ok, needs attention, not checked, could not check, with text plus a fix: a button (runs a job), a command to copy, or a link. "Check again" everywhere; a step with an open external action rechecks every 10 s while visible, for 10 min at most. Questions come from the features' own `questions()`; new text only where named here.

**1 Welcome & system checks.** Asks nothing. Shows: OS, node, npm, systemd user manager, cgroup v2, HOME and config permissions, free disk and memory (facts from diagnostics.ts, no invented minimum), herdr, pi, jq, git, podman (optional), existing config and installed features. Missing jq/git/podman: the sudo command for the distribution in /etc/os-release. Next is blocked only by systemd or HOME problems.

**2 Herdr & service.**
- herdr path (default: found path; validated by probeHerdr). Not 0.9.5: existing question herdrVersionOk, default no.
- Tool folders (`sessionPath`): found folders of pi, jq, claude plus "Add a folder". Each is held against the team trust rule (teamtrust.ts); a writable folder of yours inside HOME gets a "Fix permissions" button.
- pi missing: install button (question F1) or the command.
- Working folder for projects, default `~/projects`; created on Apply if missing. Must be inside HOME, no dot folder, not a container root.
- Port (default 8787; free or ours). Keep running after logout (linger, consent, default no, but recommended on a server).
- If herdr path or tool folders differ from the running config, "Save and check" applies just those now (same plan/consent/restart engine), because step 4 needs a working herdr and pi.

**3 Access & network.**
- Shows "Administrator access: set up". Lost the token: `main.ts rotate` command.
- "Where will you open Herdr Relay?" This computer or SSH tunnel (default) / Tailscale / reverse proxy on this machine / proxy on another machine.
- Not local: https address (origin.url), optional push contact. Other machine: address to listen on (consent lan-bind) and the firewall note.
- Shows ready-to-copy Tailscale, Caddy or nginx text with the real host and port (texts from Install.md §6). Detects a `tailscale` binary; runs nothing.
- **No lock-out, two stages.** The first apply adds the address and keeps today's access, cookieSecure unchanged. In step 8 the user opens the new address and logs in; the server sees a login connection with that Origin = proven. Only then "Finish securing" sets cookieSecure:true (second small apply). Until then the check says "Not finished: the login cookie is not yet limited to https".
- Other machine: 127.0.0.1 stops answering after the apply. The page says so before, and gives `ssh -L 8787:<address>:8787` and `deploy/setup.sh web --local`.

**4 Providers & models.**
- Packages: pi-intercom (needed for teams), pi-claude-bridge, pi-ollama-cloud: found / missing, with install buttons (F1).
- Provider rows: name, status, Sign in, Test. See B6.
- Default model: from models.list (ModelPicker). Required for a team.

**5 Agents & teams.**
- Start a team from the browser? (default yes if pi, jq and pi-intercom are there). Yes selects `team`, `ideas` (assignments need herdr-queue) and `quota`.
- TeamPicker: Small (default), Medium, Full or custom, model per role and lead. teamSetupDir is not set yet, so the catalogue comes from the engine: `team-setup/herdr-team-full.sh roles --json` of the same release.
- A role whose standard model is not available gets the step 4 default, and **the row says so** ("standard model not available, using X"). Never silent.
- Runs on this machine (default) or in containers (only if step 6 containers is on).
- Saved with settings.put as team preset "Default team"; a preset of that name is replaced only after asking.

**6 Optional features.** All off and skippable, "Set up later in Settings".
- Needs Apply: containers (project folder, signing key, Git host, image tag; consents containers, signing-key), Ollama meter (existing file or copy from pi, consent ollama-create), Claude meter (consent claude).
- Works at once, the existing settings controls embedded, marked "saved at once": alerts and delay, quiet hours, quota guard and failover, usage alert, spend limits.
- Push on this device: only offered on an https address, otherwise the reason.

DESIGN 4/6 w99197bf0-design

**7 Review & apply.** Plan from B4: what is installed, which settings change (old -> new), what is left out and why. One tick per consent with its full risk text, none pre-ticked. "Apply" is active when all are ticked. Then the live step list; during the restart "The service restarts, this page reconnects by itself".

**8 Final check.** Real checks, each with Retry and "Change this" (jumps to its step):
- service runs this version (verifyService, by the engine)
- herdr answers and lists sessions
- login works at this address; the new https address was opened (step 3) + "Finish securing"
- each chosen provider: ready + model listed; test result or "not tested"
- team scripts trusted and catalogue read; pi-intercom present; herdr-queue present
- containers: the app's own pre-flight; meters: last reading or "no reading yet"
- "Start a test session" (button, no model call): creates session `setup-check` in the working folder, waits for pi, stops and deletes it.
Then "Create your first team": New session dialog with folder and "Default team" filled in, then the Team room. "Finish" sets `finished`; failed optional checks do not block it.

**To "a team answers a task":** dialog -> existing session.new -> Team room -> New assignment (exists) -> the answer shows in the room. No new code after the dialog's prefill, except one hint line in the empty room: "Give the team its first task" linking to New assignment.

## B6. Provider login and test
- Status per provider: `pi auth check --provider <id> --json --no-refresh`, PATH = sessionPath, scope like modelprobe.ts. Shown as: ready = "Signed in"; not_ready = "Not signed in"; invalid = "Unknown provider"; anything else or a timeout = "Could not check". Never `--credentials`, never auth.json.
- Ids: the providers in models.list plus a short fixed list (P0 confirms the ids) plus "Another provider" (THREAD_PROVIDER_RE, passed as one argv item).
- claude-bridge uses Claude Code's own login: the row says so and gives `claude` as the program to sign in with.
- **Sign in**: creates (or reuses) a normal solo session `setup` in the working folder, opens its terminal, and sends `/login <id>` with the existing pane.prompt; the text is also shown to type by hand. A bar "Back to setup" is on that page. For a remote server the row explains: open the shown link on your own device and paste the final address or code back into pi (pi docs, providers.md).
- Back on step 4 the status and `models.list {refresh}` are read again. Finish offers to delete session `setup`.
- A key only in a shell profile is not seen by herdr sessions; the check uses the same environment, so it honestly says "Not signed in".
- **Test** (click only): confirm "Sends one short message to <model>. It counts against your plan or costs a very small amount." Then one `pi -p --no-session --no-tools --no-skills --no-context-files --model <ref>` in an empty private folder, 60 s, one at a time, at most one per 10 s. The ref must be in the last models.list. Result: "Answered" with time / "No answer in 60 s" / "Failed". The model's text and pi's errors are not shown or logged. Never retried by itself.

## B7. Rerun from Settings
Settings > System health gets "Run setup again" -> `#/setup`. The page opens by itself only when a draft exists and is not finished, so **existing installs never see it unasked**. A rerun starts a new draft filled with current values (`wizardvalues.ts`: question id -> value in config.json).
Installed features become changeable in the wizard only (`install` keeps "already installed"):
- Installed and unchanged: no step. Installed and changed: only its config steps, plus its installer when `status` says stale or missing. core never rebuilds here; updates stay `setup.sh update`.
- Turn off: origin (remove the chosen address), Ollama and Claude meters, team, containers (`enabled:false`). Needs `unset` in ConfigPatch, limited to MANAGED_KEYS; the entry leaves install.json. Files, keys, images and sessions stay, and the plan says so.
- quota and ideas cannot be removed (no uninstaller exists). The page says so and points to the quota guard switch.
- Hand-written keys survive (mergeConfig). A corrupt install.json or config: the wizard shows the existing refusal text and changes nothing. An install made by hand is told to run `setup.sh adopt` first.

DESIGN 5/6 w99197bf0-design

## C. Threats
| Attempt | Stopped by |
|---|---|
| Someone else opens the fresh page first (other local user, proxy visitor) | Loopback bind; 100-bit code shown only on the installer's terminal; 60 min; rate limit; the page reveals nothing but "setup needed" |
| Guessing or replaying the code | scrypt hash only, limiter, deleted at confirm; a second confirm finds token.hash and is refused |
| Blocking the owner by burning the rate limit | Window passes; `main.ts init` in a terminal always ends the gate |
| Malicious website, DNS rebinding | Existing Host list, exact Origin on POST and ws, SameSite=Strict cookie |
| Code or token in logs, URL, history, storage | POST body only; secret-like query refused; fixed audit words; form state only |
| Shell injection through an answer | argv arrays, request file, existing validators and path charset, checked again in the engine |
| Browser asks for any command or package | Fixes and packages are fixed ids; no free text reaches a command line except a provider id that matches the pattern |
| An agent edits the draft to sneak something in | Review shows the plan; apply uses the planned answers and hash; consents are never stored |
| Planted node/bash/pi in a writable folder | The door's trusted-binary rule and refused folders; runner uses the trusted PATH |
| Network change locks the owner out or opens the port | Two stages, lan-bind consent, automatic config rollback, `web --local` |
| Test button burns money | Click and confirm, one at a time, 1 per 10 s, no retry |
| Hostile text from tools in the page | Text nodes, bounded and sanitized, no raw output |
Accepted, as today: a process of the same user can read and change everything; a logged-in browser already has a shell, so Apply asks for no second password.

## D. Not buildable or narrowed
- **herdr install:** external. The repo has no pinned download or checksum. The page names version 0.9.5, links herdr.dev and rechecks.
- **node, npm, git clone, the bootstrap:** needed before any page exists.
- **jq, git, podman, uidmap, cgroup delegation:** need root. Exact command; once herdr works it can be typed in a web terminal.
- **Proxy, certificates, Tailscale, firewall, DNS:** other machines or root. Text to copy, plus a real check that the address was opened.
- **Provider sign-in:** `pi auth login` needs a terminal and the app must not take the credential, so it happens in pi's terminal inside the web UI.
- **pi's own default model:** not changed (your point 5). Used for the wizard's team; a Solo session keeps pi's default unless a model is picked.
- **Radius and OpenAI meters:** config keys exist but no setup feature does. Shown as "by hand" with a link to the reference. Adding them means reading key files; separate task.
- **Signing key at the Git host, trusting a private CA on a phone:** other systems; instructions and the public key shown.
- **Running pis need `/reload`** after quota is installed; the page says it.
- **Undo after success:** only config is rolled back; there is no uninstaller today.

## F. Question for the owner (one)
**F1. May the wizard install pi and three pi packages when the user clicks?** (pi into `~/.local` with npm and `--ignore-scripts`; pi-intercom, pi-claude-bridge, pi-ollama-cloud with `pi install`). Today the docs say the project installs none of them. It downloads third-party code that runs as the user, newest version, not pinned by us.
Recommendation: **yes**, one confirm per item naming package and source. Without it a new user needs terminal commands in the middle of the wizard. If no: the buttons become commands to copy; nothing else changes.

DESIGN 6/6 w99197bf0-design

## E. Work slices (S = src/server/setup; every slice brings its own tests)
**P0 debugger, first** (scratch HOME, throwaway herdr session, fake provider, no network). Prove: (a) systemd-run `--pipe --wait` from inside the service works, and a unit without pipe survives the service restart; (b) the door runs from a release folder; (c) pi without any login becomes idle in a new session and accepts `/login <id>` by prompt; (d) JSON shape and exit codes of `pi auth check --no-refresh`, also for claude-bridge, ollama-cloud and an unknown id; (e) `pi -p` with those flags works with an extension provider and exits; (f) `loginctl enable-linger` without a password prompt. Lead/owner, needs network: `pi install npm:...` without a terminal, npm with prefix `~/.local`.
If (c) fails: the sign-in session's shell runs `pi auth login <id>` instead.

**B1 backend: contract** (after P0). `src/shared/setup.ts`, `src/shared/protocol.ts`, S/imports.test.ts.
Accept: strict parsers both ways, unknown keys refused, limits tested. Freeze, then B and F run in parallel.

**B2 backend: gate + bootstrap** (after B1). New `src/server/{setupcode,setupgate,httpcommon}.ts` (httpcommon = headers, host/url check, body reader moved out of http.ts); `auth.ts`, `http.ts`, `main.ts`; new S/web.ts; S/{args,cli}.ts, S/features/core.ts; `deploy/{setup,install}.sh`.
Accept: no token and no code = die as today; claim writes nothing; confirm once only; wrong Host/Origin/code refused; expiry; `init` ends the gate; code and token in no log line; same process serves the login afterwards; `web` without herdr succeeds; `web` twice gives a new code without a build; all http and setup tests green.

**B3 backend: engine** (after B2, shares cli/args/setup.sh). New S/{wizard,wizardvalues,wizardfixes}.ts; S/{args,cli,types,orchestrator,configmerge}.ts, S/features/team.ts; `deploy/setup.sh`, `scripts/deploy-team-setup.sh`.
Accept: check and plan write nothing; plan lists consents; other hash = nothing written; missing consent refused; unhealthy restart restores the config; kill mid-run then retry succeeds; installed feature changed and turned off; hand-written keys kept; team installs from a release without .git; CLI install/update/status/adopt unchanged.

**B4 backend: service** (after B3). New `src/server/{setupservice,providercheck}.ts`; `ws-handler.ts`, `http.ts`, `main.ts`.
Accept: draft rev conflict; one run at a time; job readable after a server restart; interrupted detected; no raw output on the wire; test call only for a listed model, limited; login Origin seen = address proven; no draft = never opens by itself.

**F1 frontend: unlock + shell** (parallel to B2). `web/src/main.tsx`, `auth.ts`, new `web/src/setup/{SetupGate,SetupPage,StepNav,CheckList,QuestionField}.tsx`, `setup/setupstore.ts`, `setup/setup.css`; `route.ts`, `nav.ts`, `Shell.tsx`, `store.ts`, `csssource.ts`.
**F2 frontend: steps 1-4** (after F1): `web/src/setup/Step{System,Herdr,Network,Providers}.tsx`, sign-in bar in `TerminalsPage.tsx`.
**F3 frontend: steps 5-8 + Settings** (after F2): `web/src/setup/Step{Team,Optional,Review,Verify}.tsx`, `NewSessionDialog.tsx` (optional folder and preset props), `DiagnosticsTab.tsx`, the empty-room hint.
Accept F1-F3: works at 360 px and with keyboard; 44 px targets; focus moves to the step title; no browser storage; no style attributes or colour literals; every status has text; consents never pre-ticked; the page survives a reconnect during apply; existing data-testids unchanged.

**T1 tests: e2e** (after B4 + F3). `tests/e2e/setupwizard.test.ts`, `harness.ts` (start without a token), stubs.
Accept: gate -> token -> all steps with stub pi/herdr -> apply -> restart -> final check -> team -> task -> answer; reload mid-step resumes; failed restart rolls back; rerun changes a value; an existing install does not open the wizard; a hostile Origin is refused.
**T2 tests: docs** (parallel to T1). `docs/wiki/{Setup-wizard,Install,First-login-and-phone,Security-model,Configuration-reference,Troubleshooting,_Sidebar}.md`. Lead: `README.md`, `INSTALL-WITH-AN-AGENT.md`, version.

**Order:** P0 -> B1 -> (B2 -> B3 -> B4) alongside (F1 -> F2 -> F3) -> T1 + T2 -> full gate.
**Reviews:** secrev after B2 and again after B3+B4; reviewer per slice. Before release one real run on a clean user account or VM: only that proves the definition of done.

**Biggest risks:** P0(a) and (c); http.ts/main.ts edits touch every login (B2 alone in those files, full http tests); B3 is the largest slice: split it into plan/apply and rerun/turn-off if the worker's context gets tight.

## Additions after delivery (architect)
- B5 step 5: `roles --json` needs jq (`team-setup/lib/herdr-team-lib.sh:1277`). Without jq the step shows the jq fix instead of the team picker.
- Slice F3: "the empty-room hint" goes into `web/src/room/RoomPage.tsx`, next to the New assignment button (line 235).

## Security changes (binding; they override the text above)
From `.herdr-team/reports/w99197bf0-threat.md` (read it for evidence). The lead accepted all of them.

Gate and bootstrap (slice B2)
- S1: never close the listening socket between gate and app. One http server, 503 while starting, then swap the handlers. Test: a second bind fails during the whole change-over.
- S2: print the code only after the LISTEN entry for the port in `/proc/net/tcp` belongs to our uid (prove first) and the unit is active. Always print 127.0.0.1, never localhost.
- S3: the gate always binds 127.0.0.1, whatever `cfg.host` says.
- Code stored as sha256, compared in constant time, no lock-out. Confirm finding a token already there says: "If that was not you, run main.ts rotate and restart."
- The first apply after confirm records the token fingerprint in install.json.

Engine (slice B3)
- S4: core writes `cookieSecure` only when config.json has no such key. Test: core-only change on an https install.
- S5: two stages only for same-host and Tailscale. Proxy on another machine sets `cookieSecure:true` in the first apply; way back is `web --local`.
- S6: turning containers off is refused while `session-backends.json` has any entry or cannot be read.
- S7: turning origin off is one patch: remove the address; if the wizard set them, host 127.0.0.1 and allowExternalBind false; cookieSecure false only when no https origin is left and host is loopback. Warn when the current login came through that address.
- S8: "Fix permissions" only if every entry's real file in the folder is root's or ours and not group/world-writable; else list them. This folder only, `go-w`, not recursive. The engine picks the folder; the browser sends an index, never a path.
- S9: on the MERGED config refuse any overlap between container roots and each sessionPath entry, herdrBin's folder and the working folder. Also on a rerun.
- Rollback restores install.json too. The address check must accept host names and Tailscale 100.64/10 addresses, else it always rolls back. A port change warns like a host change.
- Release without .git: decide by `<repo>/.git`, never by asking git; refuse symlinks in the copied list; fail on a missing file; accept only a 40-hex commit.
- Dropped features are part of the plan hash.
- "Finish securing" drops all logins and says before it that the token is needed again. `web --local` prints that the cookie is not limited to https and points to "Finish securing".

Contract and service (slices B1, B4, F2, F3)
- Use the strict rules of `parseAnswers` (args.ts), not only the questions' validators; no `;`, `$` or space in values that go into a command to copy; tool folders PATH_RE per entry, so no `:`.
- `setup.fix` and `setup.test` carry a confirm field the server checks. Audit apply (with consent words), fix, test and finish with the login's 8 hex.
- The sessions the wizard creates get a random suffix; reuse and delete only what this wizard created. "Delete the sign-in session" is preselected (its scrollback can hold a pasted code).
- Test call: retries off, the model that answered must be the one asked, run in a scope with limits like modelprobe.ts, one limiter for the whole server plus an hourly cap.

Only if the owner allows installing (S10)
- Exact versions named in the repo and shown in the confirm; public registry forced; scripts off (as `deploy/containers/bridge.sh`). P0 or the builder must show whether `pi install` runs install scripts.

## Owner decisions (binding)
- F1 = yes: the wizard may install pi and pi-intercom, pi-claude-bridge, pi-ollama-cloud on click, **with one confirm per item**. S10 applies (exact versions named in the repo and shown in the confirm, public registry forced, scripts off).
- **The user must be told that pi is the agent needed to fully work with the web UI.** Say it in plain words in step 1 (welcome, before any check), again at the pi row of step 2 and in its install confirm, and in the Install and Setup-wizard wiki pages. Name what needs pi (teams, assignments, model choice and reporting, usage and quota guards) and what still works without it. The builder checks that list against the code; never claim more than the code does.

## Proven by P0 (binding; override the text above). Evidence: `.herdr-team/reports/w99197bf0-p0.md`
- **P1 herdr's pi integration is required.** Without `herdr integration install pi` there is no `agent_session`, so no conversation, activity or team feed. Step 2 checks it and offers the fix; the `team` feature installs it too (terminal wizard as well); step 8 checks it; the docs name it. It appears in the Review plan.
- **P2 Provider status.** `pi auth check` never sees extension providers (claude-bridge, ollama-cloud): an unknown or extension id is `not_ready` + `provider_not_found`. Built-in providers: ready = "Signed in", `credentials_not_configured` = "Not signed in", anything else = "Could not check". Extension providers: "Models available" when `models.list` has one of theirs, else "No models listed"; never "Signed in". An expired login still reads ready: only Test confirms that a provider answers.
- **P3 Sign in.** `/login <id>` only for an id pi knows (its package installed): an unknown id opens a list of OTHER providers. The pane stays `idle`, so the page says "Finish in the terminal, then Check again"; a second prompt is refused while the dialog is open. No `pi auth login` fallback. A remote user pastes the redirect address.
- **P4 Test call.** stdin closed; a message argument; test folder with `.pi/settings.json` retry off plus `--approve`; `--no-extensions -e <that provider's extension>` (none for built-ins); process group killed at 60 s; only a ref from the last `models.list` (an unknown id exits 0).
- **P5 Transient unit** inherits no environment: `--setenv` for everything, a PATH that holds node, `--expand-environment=no`, `--quiet`; write to `>&2`, never to `/dev/stderr` or `/dev/stdout` by path.
- **P6 Release without `.git`:** `test -e <root>/.git`; never ask git whether a repository is there (a HOME that is a git repo answers).
- Linger needs no password for one's own user (policy read, not run).
- Not proven (network or account): `pi install` without a terminal and whether it runs install scripts, npm with prefix `~/.local`, a completed login, the real provider packages, a clean user account.
