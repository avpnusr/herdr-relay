# Setup wizard

> Set up herdr-webui from your browser on a fresh machine, or use the terminal wizard to install, update and inspect it. This page covers the web wizard's eight steps and what it can and cannot do, and remains the reference for the terminal wizard: every option, every question that carries a risk, every exit code.

## First start in the browser

On a machine with no login token yet, one command starts the app behind a one-time setup code. You open the page, enter the code, save the login token it shows you once, and the browser walks you through eight steps. It can install pi and three pi packages (pi-intercom for teams, plus the Claude and Ollama providers), install the optional features, apply the settings and check the result. The terminal wizard (the rest of this page) stays available.

### Start it on the server

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
deploy/setup.sh web
```

Use `deploy/setup.sh web --origin https://relay.example.lan` to write that https address into `allowedOrigins` and `cookieSecure: true` from the start. `--local` is the way back from an external bind: it sets `host: "127.0.0.1"`, `allowExternalBind: false` and `cookieSecure: false`, restarts, warns that the login cookie is not limited to https, and prints the `--origin https://...` command to secure it again. The two options cannot be combined and the URL must be an `https://` origin without a path or trailing slash.

The command needs the requirements of [Install](Install.md#1-check-the-requirements): Linux with a systemd user manager, Node.js 22.18 or newer, npm, your own user (never root or sudo), and paths made of letters, digits and `._/+-`. It runs the same preflight as `install`. herdr, pi, jq, git and podman may be missing; the wizard reports them and offers a fix.

On a first start (no login token yet) it does this, in order:

- If there is no login token, no release link and no unit yet, it runs `npm ci --ignore-scripts` and builds a release under `~/.local/share/herdr-webui/app/releases/` (this can take a few minutes).
- If `config.json` is missing it writes a first one: `herdrBin` (the herdr it found, else `~/.local/bin/herdr`), `sessionPath` (the trusted directories of your `PATH`, plus node's directory), and `cookieSecure: false` unless `--origin` was given.
- It creates the setup draft in `~/.local/share/herdr-webui/setup/draft.json`, writes a new setup code (only its hash and 60-minute expiry are stored in `~/.config/herdr-webui/setup.code`, mode `0600`), installs the unit if it is missing, enables and restarts the service.
- Only after the service is active **and** its own process listens on `127.0.0.1:<port>` does it print the address and the code (four groups of five, for example `ABCDE-FGHJK-LMNPQ-RSTUV`), with the note that the code is valid for 60 minutes. When the printed address is loopback, it also prints the `ssh -L` command to reach `http://127.0.0.1:<port>` from a remote machine. A failed check prints no code.

Running `web` again before a login token exists gives a new code and expiry without rebuilding. Once a login token exists, plain `web` writes nothing: it checks that the service is active and reports the address (and points a hand-made install without `install.json` to `deploy/setup.sh adopt`); use **Run setup again** below to change settings. `web --origin URL` adds the URL to `allowedOrigins` (or writes it as the first entry), sets `cookieSecure: true` and restarts; `web --local` resets the bind and warns about the cookie.

### Unlock the browser

Open the printed address (for a loopback address on a remote server, run the printed `ssh -L` command first and then open `http://127.0.0.1:<port>`). While there is no login token, the service listens on `127.0.0.1` only and shows one page:

1. **Set up Herdr Relay** asks for the **Setup code**. Spaces and dashes are ignored and case does not matter. A wrong code says **That code did not work.**; there is no lock-out on the code. After 60 minutes the page says **The setup code has expired**: run `deploy/setup.sh web` again on the server for a new code and press **I have a new code**.
2. **Your login token** shows the new token once, with **Copy**. Save it in a password manager, tick **I saved it** and press **Continue**. The server then creates `token.hash`, deletes the setup code, signs you in and the wizard opens.
3. **A login token already exists** means someone finished setup already: sign in with the existing token. If that was not you, run `node src/server/main.ts rotate` on the server and restart the service.

The setup code is not the login token and is never stored in the browser, the URL or the journal.

### The eight steps

Every step has a title, **Step N of 8**, and **Back**, **Save and close** and **Next** at the bottom (`Back` is disabled on step 1, `Next` on step 8). **Save and close** keeps the draft on the server and returns to the app. Checks have four states: **OK**, **Needs attention**, **Not checked** and **Could not check**; each has its text and a way out: a **Copy** button for a command, a link, a fix button that asks first, or **Check again**. A step with an open command or link checks again by itself every 10 seconds while the page is visible, for at most 10 minutes. Nothing is applied until step 7.

**1. Welcome and system checks.** Asks nothing. It says plainly: **pi is the agent needed to fully work with the web UI.** Needs pi: starting a session or a team from the browser, assignments, the conversation and team feed, choosing a model and seeing which one an agent uses, and the quota and spend guards. Works without pi: viewing and controlling the terminals of your herdr sessions, replying to other agents such as Claude Code, and alerts when the lead agent of a session finishes or waits. The step shows the operating system, node, npm, the user manager, cgroup v2, HOME and directory permissions, free disk and memory, herdr, pi, jq, git and podman (optional), and your existing config and installed features. Missing tools show a copyable command, a link or their button (podman's says it is optional). In step 1, **Next** is closed while a blocking system check is open: never root or sudo, Linux only, HOME (owned by you, not group/world-writable, path character set), `XDG_RUNTIME_DIR`, the config and data directories, HOME outside any container root, and the systemd user manager.

**2. Herdr and service.** This build is made for herdr **0.9.5** and links **Get herdr from herdr.dev**. A different version shows **Continue with a herdr that is not 0.9.5?** (No is the safe answer). It shows the pi row with the same statement, and the check for herdr's pi integration: `herdr integration install pi`. Without that integration herdr reports no pi session, so the conversation, activity and team feed stay empty; the button is **Add herdr's pi integration**. The **Install pi** button asks one confirm before installing pi. **Path to herdr** is empty to use the one found. **Add the folders where pi, jq and claude were found, so herdr sessions find them?** writes those directories into `sessionPath`; the **Tool folders** list shows the folders in use and found, with **Remove** and **Add a folder** (up to 32 absolute paths using letters, digits and `. _ + - /`). A group- or world-writable folder of yours inside HOME offers **Fix permissions** when everything in it is a real entry owned by you or root and not group/world-writable; the confirm says it removes write permission for group and others from that folder only, not what is inside it. Otherwise the check lists up to 8 entries you must fix yourself. **Working folder for projects** defaults to `~/projects` and is created on Apply if missing; it must be inside HOME, not in a dot folder, and not overlap a container root. **Port** defaults to 8787; changing it moves the service, so the old address stops answering after the last Apply. **Keep running after you log out?** asks for the linger consent. **Save and check** plans only the path to herdr and the tool folders; press **Apply** in the plan to apply just those now, because step 4 needs a working herdr and pi. The port, working folder and linger wait for the final Apply.

**3. Access and network.** Shows **Administrator access: set up** and the copyable command `node src/server/main.ts rotate`, with a reminder to run `systemctl --user restart herdr-webui` afterwards. **Where will you open Herdr Relay?** offers **This computer, or through an SSH tunnel**, **Tailscale**, **A reverse proxy on this computer**, and **A reverse proxy on another computer**. A non-local choice asks for **The https address you will type** (no path, no trailing slash) and an optional **Contact for push messages** (`mailto:` or `https:`). **A reverse proxy on another computer** also asks for **Address of this server to listen on**, warns that `http://127.0.0.1:<port>` stops answering and the cookie works only over https, says to close the port to everyone but the proxy in the firewall, and shows the `ssh -L <port>:<address>:<port> user@server` command and `deploy/setup.sh web --local` as the way back. For Tailscale it shows `tailscale serve --bg <port>`; for either reverse proxy it shows Caddy and nginx texts with the real address and port. It runs none of them. For Tailscale and a same-host proxy the first Apply adds the address and keeps today's access; you then open the new address and sign in there in step 8, and **Finish securing** limits the login cookie to https. Choosing **This computer** on an install that has an https address warns that the address stops answering after the last Apply.

**4. Providers and models.** Shows the three pi packages as checks: **pi-intercom** (teams need it), **pi-claude-bridge** and **pi-ollama-cloud**, each with an **Install ...** button and one confirm per item that names the package, its exact version, `npm:` source and the public registry, and says it is downloaded and runs as your user. For pi the confirm also repeats that pi is the agent needed to fully work with Herdr Relay. The **Providers** rows show **Signed in / Not signed in / Could not check** for built-in providers and **Models available / No models listed** for extension providers (never "Signed in"). An expired login can still read **Signed in**; only **Test** proves that a provider answers. **Claude Code (claude-bridge)** says it uses the login of `claude` itself and has no Sign in button. **Sign in** on a row starts (or reuses) a solo session in your working folder, opens its terminal and, when pi is idle, sends `/login <id>`; you can also type `/login <id>` in pi. On a remote server, open the link pi shows on your own device and paste the final address or code back into pi. Finish in the terminal, then press **Check again**; the terminal page has **Back to setup**. **Another provider** adds an id made of letters, digits and `. _ -` (at most 40 characters) and shows its status with the others; **Sign in** appears only when pi knows the provider or reports a sign-in state for it. **Test** asks first: "Sends one short message to <model>. It counts against your plan or costs a very small amount."; **Yes, send it** runs one call with the model chosen from the latest list, 60 seconds at most, one at a time, at least 10 seconds apart and at most 20 per hour for the server. The result is **Answered in X s**, **No answer in 60 s**, **Failed** or **Not tested**; the model's text and pi's errors are never shown or logged. An extension provider can be tested only when its package is installed; a provider from another extension says to test it in pi. **Default model** is the fallback when a team role's standard model is not in pi's list; it does not change pi's own default, and a solo session keeps that.

**5. Agents and teams.** **Start a team from the browser?** is pre-answered yes only when pi, pi-intercom and the team role catalogue are available. Yes selects `team`, `ideas` (assignments need `herdr-queue`) and `quota`. No removes `team` from the selection; an installed `quota` guard and `ideas` (assignments) stay, and the page says they cannot be removed (the quota guard can be switched off in step 6). The team roles come from the bundled catalogue; reading them needs `jq`, otherwise the step shows the jq (and git) fix instead of the picker. **Where does the team run?** appears only when containers are selected: **On this machine** or **In containers**. The step uses the same team picker as the New session dialog: **Small**, **Medium**, **Full** preset cards, role checkboxes (at most 16 roles), a model per role and for the lead when the team runs on the host, a **Use one model for all ...** button and **Use the default** in the model picker. A role whose standard model pi does not list gets the default model and its row says **standard model not available, using <model>**; if there is no usable default it says **standard model not available: choose one**. A container team cannot change models yet and says **Models can't be chosen for containers yet.** **Save as team preset "Default team"** stores the choice; an existing different preset asks before **Replace the preset "Default team"**. The preset is then available in the New session dialog.

**6. Optional features.** Everything here is off until you choose it and can be skipped. **Set up with Apply** holds **Container sessions** (folder for container projects, empty means `~/containers`; **Create one shared SSH signing key for container sessions? (required)**, without Yes containers are not set up; optional Git host and SSH port (default 443) with a private-network question; optional container image tag), **Ollama usage meter** (in a key file of its own, or copied from pi's login) and **Claude usage meter** (optional credentials file, empty means `~/.claude/.credentials.json`). Their checks show what is missing: for containers that is podman (from the system checks), rootless mode, uidmap and network helpers, delegated cgroup v2 and, for a team, the OCI runtime and persona folder. **Alerts and limits** holds the app's own settings, each saved at once without Apply: **Alerts on this device** (only on an https address; otherwise it says alerts need one), **Wait before alerting**, **Quiet hours**, **Pause agents near the quota limit**, **Alert when a usage limit is nearly used up** and **Spend limits**.

**7. Review and apply.** It shows **Installed now: ...** and plans the whole draft; **Review again** refreshes the plan. Nothing is changed before **Apply**. The plan shows **Left out: <feature> (<reason>)** for anything dropped, each step (with **Details** for the command), every config key as `old → new` (`not set` when absent) and, if port or listen address changes, a warning that `http://<old>` stops answering with the new address and an `ssh -L` line; a proxy pointing at the old address must be changed too. It notes that pi sessions already open load a new extension only after `/reload` or a restart of the session. It lists one tick per consent with the full risk text, none pre-ticked; **Apply** is disabled until every consent is ticked. While it runs you see the live steps (**Waiting / Running / Done / Skipped / Failed**), and a restart note ("The service restarts; this page reconnects by itself") when a restart is involved.

**8. Final check.** **Checks on the server** shows the engine's checks with **Check again** and **Change this** on each failed check that belongs to an earlier step, including that the service runs this version, herdr's pi integration, the roles catalogue and the selected features. **Checks from this page** shows only what the page itself can see: chosen but not installed features, the session list, "You are signed in at <address>", each provider used by the default model or the team with its status and test result (and **Not listed:** for missing models), the roles count, container readiness and meter readings (or "no reading yet"). **Start a test session** asks first and starts a session named `setup-check-<8 hex>` with pi in your working folder, with no model call, waits until pi is idle, then stops and deletes it; the result appears in the progress box. For **Tailscale** or a same-host proxy, the first Apply writes the address but leaves the login cookie working over http; if you are signed in at the new https address the page shows **Finish securing** (if you are not, it links the address to open and sign in there first). Press **Finish securing**, then **Apply** in the plan it shows. The page warns that everyone must sign in again with the token; this limits the login cookie to https and also ends all saved browser logins at the restart. If the team feature is installed, **Create your first team** opens the New session dialog filled in with your working folder and the **Default team** preset (it warns if your saved preset differs; if a container team's containers are not ready, it asks first and can run the team on this machine instead); starting it opens the Team room. **Finish** stays available when optional checks failed because they do not stop you (it is disabled only while a setup run or a Finish is going on). If a sign-in session exists, **Delete the sign-in session** is preselected (its terminal history can hold a pasted sign-in code). **Finish** marks the setup finished and leaves the setup page. After the first team exists, an empty Team room offers **No task yet. Give the team its first task** to open New assignment.

### Run setup again

Existing installations are never shown the wizard unasked. The wizard opens by itself only when an unfinished draft exists and you enter the app at its home address. To change settings later, open **Settings > System health > Status** (the same page opens from **Diagnostics** in the sidebar foot) and press **Run setup again**. It creates a new draft, filled with the current config values, starting at step 1; **Save and close** resumes the same open draft later. If `config.json` or `install.json` changed since an open draft was saved, the button starts a new draft instead.

What a rerun does:

- An installed feature that did not change has no step. An installed feature that changed gets only its config steps, plus its installer only when its artifact is missing or stale. `core` never rebuilds itself here: updates stay `deploy/setup.sh update`.
- Turning off **The https address** removes the chosen address; if the config had opened a non-loopback host it returns to `127.0.0.1`, and `cookieSecure` becomes `false` only when no https origin is left and the host is loopback. Turning off **Ollama usage meter** or **Claude usage meter** removes its config key; the key file and credentials file stay. Turning off **Team** removes `teamSetupDir`; the team files and personas stay. Turning off **Container sessions** sets `enabled: false`; files, images and sessions stay, and it is refused while container sessions are recorded or the record cannot be read (`delete these container sessions first`).
- `quota` and `ideas` cannot be removed (there is no uninstaller for them); the quota guard has its own switch in **Alerts and limits** (and in Settings).
- Hand-written keys in `config.json` survive. A corrupt `config.json` or `install.json` is refused with its message and nothing is changed. A hand-made install without `install.json` is told to run `deploy/setup.sh adopt` first.

### What the wizard cannot do

These steps stay in your hands; the wizard gives the text or command and checks afterwards:

- **Install herdr itself.** The page names version 0.9.5, links herdr.dev and checks again; it downloads and installs nothing for it.
- **Install Node.js, npm, or clone the repository.** They are needed before any page exists.
- **Install system packages that need root** (such as jq, git, podman or uidmap tools). Missing jq, git and podman show a copyable command for your distribution; other checks name what is missing. Once herdr works you can also type the command in a web terminal.
- **Set up a proxy, certificates, Tailscale, the firewall or DNS.** It shows ready-to-copy Tailscale text (`tailscale serve --bg <port>`) or Caddy and nginx text, and checks that the https address was applied and opened; it changes none of those systems.
- **Sign in to a provider for you.** Sign in opens a pi terminal and sends `/login <id>` for a provider pi knows; Claude Code (claude-bridge) is signed in with the `claude` program itself. For a remote server you open the link on your own device and paste the final address or code back into pi. The page never asks you to type a provider credential; the only credential it copies is the Ollama key from pi's login when you tick that consent. `pi auth login` is not used as a fallback.
- **Change pi's own default model.** The model chosen in step 4 is only a fallback for team roles whose standard model pi does not list; pi's own default stays what it is.
- **Set up the Radius or OpenAI meters.** Their config keys exist, but there is no wizard step for them; set them by hand as described in the [Configuration reference](Configuration-reference.md).
- **Finish setup at your Git host or proxy.** Register the signing public key at your Git host (the wizard prints the public key and a register hint after Apply) and configure the proxy's certificate yourself; the rest is on those systems.
- **Undo everything after success, or uninstall.** There is no uninstaller. See **Rollback** below for what a failed Apply puts back.

### Rollback

A running Apply that fails after it changed the configuration or restarted the service puts the previous `config.json` and `install.json` back (or removes either if it did not exist before) and restarts. When the old configuration verifies, the run is marked **Failed: the previous configuration was put back**.

An Apply that was interrupted (for example by a reboot) leaves a record of the old configuration in `~/.local/share/herdr-webui/setup/rollback.json`. The page then shows **The last Apply did not finish.** and offers **Restore the previous configuration**, which puts both files back from that record, restarts and verifies. The `config.json` it replaces is first saved as `config.json.bak-<UTC stamp>` (only the newest 5 copies are kept). Nothing is put back unless you press it: the next Apply plans against the files as they are now, and includes the restart that is still owed. Restoring is refused while it would switch container sessions off with sessions still listed, or while a host team start runs.

This rollback covers **configuration only**. Installed pi packages, extensions, files and container images stay; nothing is uninstalled. If a host team start is running in the app's own cgroup, the restart is refused; retry after the team is idle.

## What it is

`deploy/setup.sh` is a small bash **door** that starts the wizard (`src/server/setup/cli.ts`) for `install`, `update`, `status` and `adopt`, the release core (`src/server/setup/release.ts`) for `deploy` and `back`, and the browser wizard for `web`. The terminal wizard is a Node program that runs straight from a fresh clone: it does not need `npm ci` first, because installing the packages and building the client are two of its own steps.

The terminal wizard has six commands, plus `web` for the browser wizard:

| Command | What it does |
|---|---|
| `install` (the default) | checks the machine, asks what you want, prints **one plan** with every command and every config key, asks for a `y`, applies it, then checks the result |
| `update` | pulls the checkout (only if you say so), builds a new release, re-runs only the installers whose inputs changed, restarts the service and checks that it serves the new build |
| `status` | a read-only report: what is installed, what is stale, what is missing |
| `adopt` | writes the record of an install you made by hand, so `update` and `status` can manage it |
| `deploy [<commit>] [--no-restart]` | builds a commit (default `HEAD`) into its own folder under `~/.local/share/herdr-webui/app/releases/`, switches `app/current`, and (unless `--no-restart`) reinstalls the unit from the new release, restarts and checks it |
| `back` | switches `app/current` to the previous release, restarts and checks it; it does not run `install.sh` |
| `web` | first start in the browser (see [First start in the browser](#first-start-in-the-browser)): prints the address and a one-time setup code; `--local` or `--origin URL` on an existing install adjust the bind or origin and restart |

The service runs from a fixed copy of one commit: the systemd unit points at the link `~/.local/share/herdr-webui/app/current`, which names a release folder; a running service keeps its own folder when `current` moves. The wizard's `install` and `update` also build and switch such a release. See [Deploy and back](#deploy-and-back).

The wizard keeps a small record of what it installed in `~/.config/herdr-webui/install.json` (see [the state file](#the-state-file)). **There is no uninstaller**: the terminal wizard only adds and updates. Removing things is described in [Install](Install.md#good-to-know) and [the container uninstall](Container-sessions-setup.md#uninstall-container-sessions).

You do not have to use it. Everything it does can still be done by hand: see "By hand" in [Install](Install.md).

## How to use it

### Install

An AI agent that is already running can drive this wizard for you: [INSTALL-WITH-AN-AGENT.md](../../INSTALL-WITH-AN-AGENT.md) is its runbook (answers file, token file, consent per risk, identical dry run and apply).

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
deploy/setup.sh                 # asks, shows the plan, applies it
```

An interactive run asks one question per feature (the defaults are safe), then prints the plan and waits for `y`. A run without a terminal needs `--yes` and an explicit feature list:

```bash
deploy/setup.sh install --yes --features core,quota --no-start --token-file ~/webui-token/login.token
```

`--dry-run` prints the plan and changes nothing. `deploy/setup.sh status` can be run at any time and writes nothing.

**The login token.** In a terminal the wizard creates the token and prints it **once, on stdout alone** (everything else goes to stderr, so you can redirect the rest away). With `--yes` or without a terminal it never prints a token. Such a run needs either an existing login token or `--token-file PATH`:

> --yes (or a non-TTY run) needs an existing login token or --token-file PATH: run `node src/server/main.ts init` once in a terminal, or pass --token-file PATH (created 0600, never printed)

The refusal has exit code 2 and nothing has been written. `--token-file` writes the plaintext into that file (mode 0600, created new) and prints only its path. The path is checked **before anything else happens**: it must be absolute, its directory must exist and be a directory of yours with mode 0700, and the file must not exist yet; otherwise the run exits 2 with nothing written. An existing login token is **never** rotated by `install`.

**After the apply.** When `install` itself started the service, it **verifies** the result: the service is active, it serves the build you just made (the same check as in [Update](#update)), the login token is intact, and every feature that was applied runs its own check (for `containers`, the app's own container pre-flight with the configured image tag). A failing check exits 3 and does **not** undo anything: what was applied stays, and `install.json` is still written. If a non-core feature fails, its remaining steps are skipped (`<step>: skipped (<feature> failed)`) and the other features are still installed.

**Adding features to a running install.** `install` on a host that already runs the service installs only what is missing. When that changes `config.json`, the wizard first lists any host team starts running in the service's own cgroup (a restart cuts them off) and then asks `restart now?` (default yes). Under `--yes` it restarts, unless `--no-restart` is given (which beats `--yes`) **or host team starts are running**: then the restart is skipped and listed as a manual step; when you decline or pass `--no-restart` it prints `restart the service to activate: systemctl --user restart herdr-webui`.

**Where the config lives.** `install`, `update` and `adopt` only work on the standard config directory, `~/.config/herdr-webui`. A `HERDR_WEBUI_CONFIG` that points anywhere else is refused with exit 2 (`status` and `--dry-run` accept it). The door makes this check, and the check of a bad `--token-file`, **before it creates anything**: such a refusal leaves no config directory and no lock file behind.

### Options

| Option | Meaning |
|---|---|
| `--yes` | no questions. Needs `--features LIST` or `--no-features`. Defaults apply. A risky feature you select is installed only when its consent token is passed (below) |
| `--features a,b,c` | the features to install, from `core`, `origin`, `quota`, `ideas`, `ollama`, `claude`, `team`, `containers`. `core` is always included; a feature that another one needs is added automatically. Not valid with `update` |
| `--no-features` | only `core` |
| `--accept-risk a,b` | consent tokens for the risky answers (below). Repeatable: several `--accept-risk` options are merged |
| `--answers FILE` | answers to the questions as strict JSON ([below](#answers-file)). The file must be a regular file of yours, at most 64 KiB |
| `--dry-run` | plan and print, apply nothing, create nothing |
| `--no-start` | install, but do not enable and start the service |
| `--no-restart` | `install`, `update` and `deploy`: do not restart the running service. `install` prints the manual restart command; `update` and `deploy` switch the new release to `current` and leave the service on the old one until a restart (see [Update](#update) and Deploy and back) |
| `--pull` / `--no-pull` | `update` only (a usage error on `install`, `status` and `adopt`): always / never pull the checkout. The default is to ask |
| `--force` | `update` only (a usage error elsewhere): go on with a pull although the checkout has local changes |
| `--repin-remote` | `update` only: re-pin the remote to the **current** `remote.origin.url` after you checked it (see [Update](#update)). The door skips the pull and the pin comparison; with `--pull` it is refused (exit 2). A usage error on every other command |
| `--accept-token-change` | `update` only: after a legitimate `rotate`, accept the changed login token and record its new fingerprint (see [Update](#update)). A usage error on every other command |
| `--token-file PATH` | with `--yes`: write a new login token to PATH (0600) instead of printing it |
| `--help` | the short usage text (answered by the door, no Node needed) |

Unknown options and unknown feature ids are a usage error (exit 2). The two options `--pulled` and `--prev-commit` belong to the door and are refused when you type them.

### What it asks and installs

| Feature | What it does | Default |
|---|---|---|
| `core` | the web UI as a user service: creates the data and config directories (mode 0700), `npm ci --ignore-scripts`, builds the client in a fixed release folder under `~/.local/share/herdr-webui/app/releases/` and switches `app/current`, writes `herdrBin` (and `cookieSecure: false` unless you chose HTTPS) into `config.json`, runs `deploy/install.sh` for the unit (which runs `app/current`), optionally enables and starts the service and enables linger. Optionally writes the directories where pi, jq and claude were found into `sessionPath` | on |
| `origin` | phone access behind a TLS proxy: validates and writes your `https://` origin into `allowedOrigins`, optional push subject. It installs **no** proxy; it prints what to do. For a proxy on another machine it also sets `host` and `allowExternalBind` (consent `lan-bind`) | off |
| `quota` | the quota guard, the usage exporter, the budget guard ([Spend limits](Spend-limits.md)) and the [model switch](Team-room.md) as pi extensions (`deploy/quota-guard/install.sh`). Needs pi | on when `~/.pi/agent` exists |
| `ideas` | the `herdr-ideas` and `herdr-queue` ([Worker queue](Worker-queue.md)) commands and their pi skills (`deploy/ideas/install.sh`). Needs pi | off |
| `ollama` | the Ollama usage meter: either point `config.json` at an existing key file, or create the key file from pi's `auth.json` (consent `ollama-create`) | off |
| `claude` | the Claude usage meter (consent `claude`); points `config.json` at the Claude Code credentials file (never read by the wizard) | off |
| `team` | the team start: runs `scripts/deploy-team-setup.sh` (needs `git`, `jq`, `pi`, and either a git checkout or a release with a valid `release.json`), installs herdr's pi integration (`herdr integration install pi`) so the team feed works, installs the ten bundled team personas into `~/.pi/agent/agents` when absent, and writes `teamSetupDir` | off |
| `containers` | container sessions: builds the image, builds the package tree when the pi packages are installed, creates the shared signing key (consents `containers` and `signing-key`), writes the `containers` block with one project root. Needs rootless Podman, `newuidmap`, `newgidmap`, `pasta` or `slirp4netns`, cgroup v2. See [Container sessions](Container-sessions.md) | off |

A selected feature that cannot be installed (a blocking prerequisite check such as `claude` without a credentials file, a plan error, or a consent that is missing or declined) is **dropped alone**: it is listed as failed in the final report with the reason, everything else is installed, and the run exits 3. If the dropped feature was the only thing the run was going to apply (for example `install --yes --features core,claude` on a host that already has `core` installed, without the `claude` token), nothing is applied at all and a missing consent is a **refusal**: `refused: ...` and exit 2. It is never recorded in `install.json`. A dry run says `would skip: <feature>: <reason>` and exits 0.

The final report also prints what the run found and what you still have to do by hand. After `containers` it shows the image id and its revision, the three package versions and the sha256 of the package tree, and it shows the **public** half of the signing key with the advice to register it at your Git host as a signing key and as a **read-only** deploy key; `status` repeats the line while containers are installed. The private key is never printed.

### Consent tokens

A feature or answer that carries a risk shows its risk text **before** it asks. In an interactive run you need an explicit `y`. Under `--yes`, **selecting a risky feature plus holding its token is the consent**: `--features claude --accept-risk claude` installs it, `--features claude` alone drops `claude` (exit 3, nothing of it written, the other features are installed). A safe choice never needs a token (for Ollama, pointing at an existing key file is safe; creating the key from pi's `auth.json` is the risky choice).

| Token | The risk text |
|---|---|
| `containers` | container sessions run whole projects in a container: the project's files and its git operations happen inside a sandbox on this machine |
| `signing-key` | one dedicated ssh signing key is created and every container session can use it: register only read-only deploy keys with your Git host, never a key that can push |
| `claude` | the Claude usage meter reads your OAuth token and sends it to an undocumented Anthropic endpoint (a ToS caveat): enable it only if you accept that |
| `linger` | enabling linger keeps the web terminal (a remote shell as you) running without a login session |
| `lan-bind` | allowExternalBind makes the app listen on another interface: the proxy machine (and everything that can reach it) can connect - put TLS in front |
| `ollama-create` | the Ollama key is copied out of pi's auth.json and sent only to ollama.com |

### Answers file

`--answers FILE` is strict JSON; an unknown key, a wrong type or a bad value is a usage error that names the key, never the value. Every key is optional. The presence of `claude` or `containers` is the answer "yes, enable it" for that feature (it still needs its consent token under `--yes`):

```json
{
  "v": 1,
  "herdrBin": "/home/<user>/.local/bin/herdr",
  "port": 8787,
  "enable": true,
  "start": true,
  "linger": false,
  "sessionPath": false,
  "signing": true,
  "origin": { "url": "https://webui.example.lan", "proxy": "same-host" },
  "ollama": { "mode": "create-from-pi" },
  "claude": { "path": "/home/<user>/.claude/.credentials.json" },
  "containers": {
    "roots": ["/home/<user>/containers"],
    "gitHost": { "host": "git.example.internal", "port": 2222, "allowPrivate": true }
  }
}
```

- `enable` / `start` / `linger` / `sessionPath` answer the questions of `core` (start the service, enable linger, write the found tool directories into `sessionPath`).
- `signing: true` is the answer to "create the shared signing key" for container sessions (consent `signing-key`). Without it the `containers` feature is cancelled, because the app mounts the signing directory unconditionally.
- `ollama.mode` is `existing` (then `ollama.path` is required) or `create-from-pi` (consent `ollama-create`; the key goes to `ollama.path`, default `~/.config/herdr-webui/ollama.key`, and `config.json` is pointed at it).
- `containers.roots` is a **list** of absolute paths; `gitHost` is optional (`port` defaults to 443).
- `containers.image` is the image tag to build and use (`^[a-z0-9./:_@-]{1,128}$`). The default is `localhost/herdr-webui-agent`; the tag is written to `config.json` (`containers.image`) **only when it differs from the default**, and `build.sh` is run with `--tag`. On a host that already configured another tag, the wizard keeps using that one.
- `port` is the port of the web UI; it is written to `config.json` only when it is not the default 8787.
- `origin.proxy` is `same-host` or `other-machine` (which also takes `host` and needs the `lan-bind` token).

The paths use the installers' character set: letters, digits and `. _ / + -`.

### Update

```bash
deploy/setup.sh update          # pulls (after asking), rebuilds, re-runs what changed, restarts
```

The door and the wizard split the work on purpose, so the **new** code always runs the update:

1. The door takes the lock. It decides first whether it will **pull**: `--pull` is the confirmation; `--no-pull`, a dry run, `--yes` alone and a run without a terminal never pull (the last two say so in one line). A checkout without `.git` (a tarball) never pulls either. If it will not pull, the door starts no git process at all and does not look at the checkout's git settings or working tree.
2. If it will pull, the door first checks that `.git` is a plain directory, that `.git/commondir` is absent, and that `.git/config` (and `config.worktree`) sets nothing that can run a program or redirect the fetch (a pager, an external diff, a credential helper, `url.*.insteadOf`, an `include`, a proxy, TLS settings, a submodule, a `protocol.allow` or `protocol.<name>.allow` setting, a remote whose name contains a colon, a `gpg.*.program`...); data keys such as `gpg.format = ssh`, `user.signingkey` or `commit.gpgsign` are fine. It refuses a symlinked, non-directory, non-empty or unlistable `.git/remotes` or `.git/branches`, and it refuses an index that holds a gitlink (mode 160000) before running `git status`, because status would enter that repository. Then it refuses a working tree with local changes unless you pass `--force`.
3. **The remote is pinned, and never re-pinned silently.** `install.json` records the SHA-256 of the remote URL (`remoteUrlSha256`, of the raw configured `remote.origin.url`; the raw URL is never stored). The door prints the URL it is about to fetch from (without userinfo and control characters), hashes it and refuses on a mismatch; the wizard itself never prints the raw URL. The pin is written only when none exists yet, right after a pull the door verified, or when you pass `--repin-remote`. If `remote.origin.url` changed and you did **not** pull, the update keeps the **old** pin and prints `remote.origin.url changed since it was pinned: NOT re-pinned (check the URL, then re-pin with: setup.sh update --no-pull --repin-remote)` as a warning (the exit code follows the rest of the run). After you checked the new URL, `deploy/setup.sh update --no-pull --repin-remote` (or just `update --repin-remote`: the door skips the pull and the pin comparison, prints `repin: the pull is skipped; the wizard re-pins the remote`, and refuses the flag together with `--pull`, exit 2) re-pins and reports `the remote pin was RE-PINNED to the current remote.origin.url (<url without credentials>) (--repin-remote)`. A legacy file that still has the raw URL is compared as before. With no pin at all the door prints a loud `WARNING remote not pinned` and goes on. A remote that is a **local path** or a **helper transport** (`name::address`, such as `ext::...`) is refused by the hardened pull: use a `git://`, `https://` or `ssh://` remote, or pull by hand and pass `--no-pull`.
4. The door fetches from exactly that URL, shows the remote URL (credentials removed), the new commits and a `git diff --stat` of `deploy`, `scripts`, `team-setup` and `package-lock.json`, asks (unless `--pull`) and then fast-forwards to **exactly the commit it showed**. It never merges, rebases or resets. Hooks, fsmonitor, pager, external diff and global git config are off, only the `https`, `ssh` and `git` transports are allowed and git runs from a fixed `PATH`.
5. The door then starts the **new** `cli.ts` in a fresh process. It **first** validates your current `config.json` with the new build's validator (a key the new build rejects stops the update, names the key and changes nothing). Then it runs `npm ci --ignore-scripts` in the checkout and builds the new release in `~/.local/share/herdr-webui/app/releases/<12 hex>/` (a fixed copy of the commit; uncommitted files do not get in), switches `app/current` to it, and then looks at each feature `install.json` lists. A failed build leaves the live release untouched and stops before the switch; a release whose `dist/web/index.html` has no `assets/` reference is rejected after the switch (the service still runs the old release, and the rolled-back `current` is available with `deploy/setup.sh back`).
6. **An update acts only on features that are installed and configured.** A feature whose installer inputs changed is re-run, and the reason is printed. A feature whose artifact is **missing** is only reported, with the manual command (`deploy/setup.sh install --features <id>`): the update never reinstalls it, and it never creates the signing key (a missing signing agent directory is also a manual step).
7. It regenerates the unit (`deploy/install.sh` points it at `app/current` and saves the old unit as `herdr-webui.service.prev`), then **asks whether to restart** (`--yes` answers yes, `--no-restart` skips the question). On yes it runs `systemctl --user reset-failed herdr-webui`, restarts and verifies. If you decline or pass `--no-restart`, the new release is already `current` and the service keeps running the old code; `status` says `restart pending`. Before a restart the wizard lists the host team starts running in the service's own cgroup, because the restart cuts them off.
8. It checks, in a bounded poll (at most about 20 s, three seconds per request), that the service is active and that the page it serves is the build of the current release: the app rewrites small parts of `index.html` when it serves it, so the wizard compares the **asset references** and the hash of the referenced script, not the page bytes. A failure at this point happens **after** the apply (exit 3; the new release is already live). It also checks that your **login token is unchanged**. The token check compares the fingerprint of `token.hash` with the one recorded at install time: a change without a `rotate` is a loud, blocking finding (someone may have replaced the token). After a legitimate `node src/server/main.ts rotate` run `deploy/setup.sh update --accept-token-change`: the update then continues, reports the change as **accepted** and records the new fingerprint.

**Teams and the worker queue.** If the `ideas` feature and the `team` feature are installed and their inputs changed, `update` re-runs their installers before the restart it asks for: the new `herdr-queue` CLI comes with `ideas` and the team script with `team`. The CLI must be the new one before the server rotates the queue log. When you update by hand, the order is: new CLI (`bash deploy/ideas/install.sh`), team script (`scripts/deploy-team-setup.sh`), then restart the service ([Install](Install.md)).

**Rollback.** When a previous release exists the rollback is `deploy/setup.sh back` (the wizard prints it on a failure; `deploy` and `back` also switch back by themselves when a new release fails to start or verify). The first deploy or update has no previous release: the report then prints the manual steps - `rm -f ~/.local/share/herdr-webui/app/current`, check out the previous commit, `npm ci --ignore-scripts`, `bash deploy/install.sh`, `systemctl --user reset-failed herdr-webui`, `systemctl --user restart herdr-webui` - or "the old source is needed" when no previous commit is known (a tarball). **Before the first deploy**, record the commit the service is running now (`git rev-parse HEAD` in the checkout, or the version in `status`/Diagnostics): with no previous release a failed first start returns to the checkout, which is already at the new code you pulled. If you go back to a version before 0.4.1, that version ignores `sessions.json`: delete `~/.config/herdr-webui/sessions.json` afterwards, otherwise a login you ended there can come back with the next update. With container sessions, read the [downgrade note](Container-sessions-setup.md) first: an older version may refuse the newer session list.

### Deploy and back

`deploy/setup.sh deploy [<commit>] [--no-restart]` builds one commit (default `HEAD`) into its own folder under `~/.local/share/herdr-webui/app/releases/<12 hex>/`; `deploy/setup.sh back` returns to the previous one. A release folder holds the code, its own `dist/web` and `release.json` (`commit`, `source`, `builtAt`); the unit runs `~/.local/share/herdr-webui/app/current`, and `app/previous` names the release before it. A running service keeps its own folder after `current` moves.

- **`deploy`** runs `git archive` of the commit for a git checkout (uncommitted files never get in; a tarball copies the tree without `.git`, `node_modules` and `dist`), needs a matching `node_modules` next to the lock file (run `npm ci --ignore-scripts` first when the lock file changed), builds the client inside the release and runs `main.ts check`. It then moves `app/previous` and `app/current`, runs the new release's `deploy/install.sh` (unless `--no-restart`), restarts and verifies the release's own `dist/web`. If the start or verification fails it switches back by itself (to the old release, or to the checkout on a first deploy), restores the old unit, restarts and verifies; exit 3. If that rollback fails too, it prints `systemctl --user reset-failed herdr-webui` and `systemctl --user restart herdr-webui`. Only the newest 3 releases are kept; `current`, `previous` and a release in use by a running process are never deleted.
- **`deploy --no-restart`** builds and switches `current`, but does not run `install.sh`, restart or verify. The service keeps running the old release until a restart. On a first deploy the unit still points at the checkout; the output says to run `deploy/install.sh` before the next restart (a restart alone will not switch). Otherwise it says `restart pending`.
- **`back`** swaps `current` and `previous`, runs `reset-failed`, restarts and verifies. It does **not** run `install.sh` or rewrite the unit: it assumes the unit already points at `app/current`. It is refused with exit 1 when there is no previous release, when `current` and `previous` are the same, or when either release has no valid `release.json`; when the restarted release fails to verify, it swaps back, restarts and verifies the one that was current, and exits 3.
- **First upgrade from an install that ran the checkout:** nothing changes until the first `deploy`. Record the commit the service is running now before pulling the new code or deploying. The first `deploy` has no `previous` release: if it fails to start, it removes `current`, restores the previous unit and restarts the checkout, which is already at the new code you pulled. Check out the recorded commit, run `npm ci --ignore-scripts && npm run build` and restart if you need the old version back.
- **A broken `current`:** `deploy/install.sh` refuses a `current` that is not a symlink or lacks `src/server/main.ts` or `dist/web/index.html` (`not a usable release`); it never falls back to the checkout. Run `deploy/setup.sh back` to return to the previous release; if there is none, remove the link and run `deploy/install.sh` from the checkout.

### Status and adopt

`status` prints the installed version (from the unit's release `release.json` when it runs a release, else the checkout), per feature one of `installed and up to date`, `stale`, `missing artifact` or `not installed` (`core` is stale when the login token fingerprint, the generated unit text or `package-lock.json` changed, unless the unit runs a release; the `team` feature is missing when `<teamSetupDir>/DEPLOYED_FROM` is gone), the linger and signing-key state, the project roots, and the manual steps that remain. It warns `restart pending` when a release is current but the unit still points at the old path or the running process is still in another folder. It writes nothing and needs no lock.

`adopt` is for an install you made by hand. It finds the artifacts by their markers (the generated unit, the `.herdr-webui-installed` marker files, the config keys) and writes `install.json`. It also takes over the team scripts (`teamSetupDir` with its `DEPLOYED_FROM` marker). The risky features (`claude`, `containers`, `ollama`) are only taken over from config keys, never from artifacts alone: each one is asked with its risk text, and under `--yes` a held consent token adopts `claude` and `containers`. An existing Ollama key file (a regular file of yours with mode 0600) is adopted without a token. The recorded fingerprints are empty, so the next `update` reinstalls each piece once. A directory without a marker is reported and never adopted. A corrupt `install.json` is replaced only with `--force`, after a backup copy.

### The state file

`~/.config/herdr-webui/install.json` (mode 0600, strict schema `v: 1`) records when the install happened, the checkout's commit and the previous one, the remote URL, and for every installed feature a **fingerprint** of what its installer copied or baked in (hashes of the source files and of values such as the node path). `update` and `status` compare fingerprints, never a rebuild, to decide what is stale. A hand-edited or corrupt file is refused with a hint to run `adopt --force`; it is never taken as consent. The file holds no secret.

### Exit codes

| Code | Meaning | What to do |
|---|---|---|
| 0 | done | |
| 1 | refused, or a **core** step failed | read the reason (stderr, or `Failed: - core: ...` in the report). For `install`: a preflight block, a lock held by another run, a failed core step. For `update`: the preflight, a missing or corrupt `install.json`, a config the new build rejects, a build that has no `assets/` reference, a failed `npm ci`, release build, unit step or restart, a dirty tree or a changed remote (the door's refusals). A failed update prints the rollback commands |
| 2 | usage error, no terminal and no `--yes`, a non-interactive install without a login token or with a bad `--token-file` directory, a `HERDR_WEBUI_CONFIG` outside `~/.config/herdr-webui`, an update-only flag on another command (`--pull`, `--no-pull`, `--force`, `--accept-token-change`, `--repin-remote` on `install`, `status` or `adopt`), `--repin-remote` together with `--pull`, or a **consent-only refusal** (nothing would be applied because a consent token is missing) | fix the command line or pass the token. The text names the key, the option or the token; nothing was written |
| 3 | applied, but a **non-core feature** failed or was dropped (for any reason other than a consent-only refusal), **or the final verification failed** (after `install` started the service, or after `update`) | the report lists what failed: a dropped or failed feature, an installer that failed during an update, or a verification finding after everything was applied (the service is not active, it serves another page or another `.js`, it did not answer within the bounded poll, or the login token changed). For a feature: fix the cause and run `install` again, it adds only what is missing. For a verification finding: the new build is already live; read the finding, use the printed rollback commands if you need them |
| 130 | interrupted (Ctrl-C) | the lock is released. Look at `status`, then run it again |

For `deploy` and `back`: exit 1 means refused or failed before the switch (the live service is untouched); exit 2 is a usage error; exit 3 means it switched or restarted but verification failed and it switched back by itself, or the rollback itself failed (then the two manual commands are printed); exit 130 means interrupted before the switch.

## Good to know

- **One run at a time.** The door holds an exclusive lock on `~/.config/herdr-webui/.setup.lock` (`flock`, package `util-linux`). A second run exits with "another setup is running". The kernel releases the lock when the run dies. The web wizard follows the same rule: one changing run goes on at a time, checks and plans are refused with "Another setup run is going on. Try again when it is finished." while one runs.
- **The web wizard's own sessions.** Its sign-in session is named `setup-<8 hex>` and its test session `setup-check-<8 hex>`. If `sessionNamePrefix` is set, those names are refused (`forbidden`) and sign-in and the test session cannot start; the rest of the wizard still works. The sign-in session's terminal history can hold a pasted provider code, so step 8 preselects **Delete the sign-in session**.
- **Test calls count.** A provider **Test** sends one short message (`Reply with the single word OK.`), runs pi with no tools, skills or extensions for at most 60 seconds, one at a time, at least 10 seconds apart, and at most 20 per hour for the whole server. Only a model in the latest list can be tested, and an extension provider's package must be installed first. The test never retries by itself and shows no model text or pi error.
- **The door is strict about its environment.** It refuses root, `sudo`, `doas` and `pkexec`, a `HOME` that group or others can write to, and a config directory that is not a real directory of yours with mode 0700. It finds `node`, `git` and `flock` only in trusted directories on your `PATH` (owned by you or root, not writable by others) and never in a container project root, the data directory or the checkout's `dist` and `node_modules`. `NODE_OPTIONS` and `NODE_PATH` are cleared.
- **`HERDR_WEBUI_CONFIG`** names the config file; its directory is the config directory (it must be an absolute path). The wizard has no `--config-dir`. For a test run on a scratch `HOME`, set `HOME` and `XDG_RUNTIME_DIR` (`/run/user/<uid>`) and keep everything else.
- **Nothing secret is printed.** The only secrets the setup can show are the login token once (on stdout in a terminal, written to `--token-file`, or shown once on the unlock page after the setup code is claimed) and the setup code printed by `deploy/setup.sh web` (valid for 60 minutes). Keys and credentials files are copied or referenced, never printed or logged; the signing key's public half is printed on purpose. The setup code, login token and any provider sign-in code never go into the journal or a URL; the setup code is stored only as a hash in `setup.code` and the token only as a hash in `token.hash`. A provider sign-in code pasted into pi can stay in that session's terminal history, which is why step 8 preselects deleting the sign-in session.
- **It is not a proxy installer.** For `origin` it prints the guidance and stops; see [Install](Install.md#6-use-it-from-a-phone-https).

## See also

- [Install](Install.md): requirements, the quick start and "By hand"
- [Container sessions: setup](Container-sessions-setup.md)
- [New sessions and teams](New-sessions-and-teams.md)
- [Security model](Security-model.md)
- [Troubleshooting](Troubleshooting.md)
- Deployment details: [deploy/README.md](../../deploy/README.md)
