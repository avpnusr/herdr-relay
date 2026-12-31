# Install

> Get herdr-webui running on your Linux machine: set it up in the browser with `deploy/setup.sh web` (or use the terminal wizard, or do the steps by hand), create your login token, run it as a service and (for a phone) put HTTPS in front of it.

## What it is

herdr-webui is one small Node service that runs as **your user** on the machine where your [herdr](https://herdr.dev) sessions run. It shows
those sessions in a browser. There is one service, one user and no multi-user mode. It talks to herdr through its sockets and the `herdr` command,
and it starts new sessions as small systemd units of your user manager.

## How to use it

### 1. Check the requirements

| You need | Version | Why |
|---|---|---|
| Linux with a systemd **user** instance and cgroup v2 (`/sys/fs/cgroup/cgroup.controllers` exists) | any recent distribution | the service, and starting sessions from the browser |
| [Node.js](https://nodejs.org) | **22.18 or newer** (it runs the `.ts` files directly) | the server and the build |
| npm | comes with Node | installing packages and building the client |
| [herdr](https://herdr.dev) | **0.9.5** (protocol 22), usually `~/.local/bin/herdr` | the sessions themselves |
| [pi](https://pi.dev) | **1.12.0** (the web wizard can install it) | the agent in sessions started from the browser |
| A modern browser | iOS 16.4+ or Android Chrome for push | the UI |

Without cgroup v2 or a running user manager the app still shows your sessions, but it refuses to **start** one from the browser (the answer is `failed`
and nothing is left behind). Check with `systemctl --user is-system-running`: it must not say `offline`.

**pi is the agent needed to fully work with the web UI.** Needs pi: starting a session or a team from the browser, assignments, the conversation and team feed, choosing a model and seeing which one an agent uses, and the quota and spend guards. Works without pi: viewing and controlling the terminals of your herdr sessions, replying to other agents such as Claude Code, and alerts when the lead agent of a session finishes or waits.

The runtime npm packages are only `ws`, `@xterm/xterm`, `@xterm/addon-search`, `web-push`, and for the agent API `@modelcontextprotocol/server` and `oidc-provider`. Everything else (Vite, Preact, TypeScript, Playwright) is a build or test tool.

### 2. The setup wizard (recommended)

**First start in the browser.** On a machine without a login token, `deploy/setup.sh web` installs the app (running `npm ci --ignore-scripts` and building a release on a fresh clone), writes a first config, starts the service and prints the address and a one-time setup code valid for 60 minutes. Open the address (it prints an `ssh -L` line when the address is loopback), enter the code, save the login token the page shows once, and follow the eight steps: system checks (with four ways to start: existing pi setup, connect a provider, run a local model, or monitor existing sessions), herdr and service, access and network, providers and models, agents and teams, optional features, review and apply, final check. Every step, button, limit and what the wizard cannot do is in [Setup wizard](Setup-wizard.md#first-start-in-the-browser); the providers, local models and first team are walked through in [Install pi and providers](Install-pi-and-providers.md). With `--origin https://...` it starts with an https address; `--local` resets an external bind to loopback and warns that the cookie is not limited to https.

**herdr's pi integration.** The conversation, activity and team feed need `herdr integration install pi` (without it herdr reports no pi session). The web wizard checks it in step 2 and offers **Add herdr's pi integration**; the `team` feature installs it too, and the last step checks it again.

**The terminal wizard.** One command checks your machine, asks what you want, prints **one plan** (every command, every config key), asks for a `y` and applies it. It runs from a fresh clone, before `npm ci`.

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
deploy/setup.sh                  # install: questions, the plan, apply, check
deploy/setup.sh install --dry-run   # only print the plan (needs --yes --features ... without a terminal)
deploy/setup.sh status           # read-only report of what is installed
deploy/setup.sh update           # later: pull, build a new release, re-run what changed, restart, verify
deploy/setup.sh deploy [commit]  # build a commit into its own release folder, switch and restart (or --no-restart)
deploy/setup.sh back             # switch back to the previous release and restart (does not reinstall the unit)
deploy/setup.sh adopt            # take over an install you made by hand
```

What it can install: the service itself (`core`), phone access settings (`origin`), the quota guard, usage exporter, budget guard and model switch (`quota`), the `herdr-ideas` and `herdr-queue` commands (`ideas`), the Ollama and Claude usage meters (`ollama`, `claude`), the team start (`team`) and container sessions (`containers`). The risky ones show their risk text first and need an explicit `y`; without a terminal, selecting one plus its consent token (`--accept-risk`) is the consent. Your login token is created in the terminal and shown **once**; a run without a terminal never prints one and needs an existing token or `--token-file PATH`.

The **web wizard** installs the same features and can also install pi and three pi packages (`pi-intercom`, `pi-claude-bridge`, `pi-ollama-cloud`) on their install buttons, each after its own confirm naming the exact version and source. The terminal wizard does not install pi or those packages; `quota`, `ideas` and `team` need pi already installed.

When `install` started the service it also verifies the result (service active, serving the new build, each applied feature's own check); a failing check exits 3 and undoes nothing.

A run without questions, for scripts:

```bash
deploy/setup.sh install --yes --features core,quota --no-start --token-file ~/webui-token/login.token
```

Exit codes: 0 done, 1 refused or a core step failed (a failed `npm ci`, release build or switch, unit step or restart included), 2 usage error, a refusal for lack of a consent token or of a login token (non-interactive), a misplaced option or config directory, 3 applied but a non-core feature failed (also a risky feature selected without its consent token) or the final verification failed, 130 interrupted. Every option, every question with a risk, the update flow and its rollback are in [Setup wizard](Setup-wizard.md).

**With an AI agent instead of a terminal:** a running Claude Code or pi can do these steps for you from [INSTALL-WITH-AN-AGENT.md](../../INSTALL-WITH-AN-AGENT.md). It uses the same wizard, asks you for every choice and for a yes to every risk, and never reads your login token.

Neither the terminal wizard nor the agent route ever asks for a default model: such an install keeps the built-in model mix until you choose a default in **Settings > Providers & models**.

The wizard never installs a proxy and has no uninstaller. If you prefer to see every step, the manual path below does the same.

### 3. By hand: get it, build it, create your login token

Steps 3 to 5 are what the wizard does for `core`.

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
npm ci --ignore-scripts                  # installs the packages for the release build
deploy/setup.sh deploy --no-restart      # builds HEAD into a release folder, switches app/current
node src/server/main.ts init             # prints your login token ONCE
```

`deploy --no-restart` builds a fixed copy of the commit under `~/.local/share/herdr-webui/app/releases/` and points the link `~/.local/share/herdr-webui/app/current` at it; it does not install the unit or start anything yet. (For a development checkout without a release you can still run `npm ci --ignore-scripts && npm run build` and `deploy/install.sh` will use the checkout.)

`init` prints the token **exactly once**. Put it into a password manager. Only a hash is stored (`~/.config/herdr-webui/token.hash`, mode 0600).
A second `init` prints no token, only a note that one exists. `node src/server/main.ts rotate` makes a new token; it takes effect when the service restarts (until then the old
token still works). More in [Security model](Security-model.md).

### 4. Try it locally (two minutes)

The service will not start without a config file, so create a minimal one. `cookieSecure: false` allows plain `http://` and is for a first look on
your own machine only:

```bash
mkdir -p ~/.config/herdr-webui
echo '{ "cookieSecure": false }' > ~/.config/herdr-webui/config.json
node ~/.local/share/herdr-webui/app/current/src/server/main.ts      # then open http://127.0.0.1:8787 and sign in with the token. Stop it with Ctrl-C.
```

Every key has a default (port 8787, loopback only, `herdr` in `~/.local/bin`). Unknown keys are an error, so a typo is caught at start. All keys:
[Configuration reference](Configuration-reference.md).

### 5. Run it as a service

```bash
deploy/install.sh                           # writes the systemd user unit; starts nothing
systemctl --user enable --now herdr-webui
loginctl enable-linger $USER                # otherwise the service stops when you log out
journalctl --user -u herdr-webui -f         # the log and the audit trail
```

`deploy/install.sh` writes the unit to run `~/.local/share/herdr-webui/app/current` when that link exists (else the checkout) and keeps the old unit as `herdr-webui.service.prev`. A `current` that is not a symlink or lacks `src/server/main.ts` or `dist/web/index.html` stops it (`not a usable release`); it never falls back to the checkout. It also stops with a message when the build (`dist/web`) or `token.hash` is missing, when Node is older than 22.18, when `node` does not resolve to an absolute path, or when the checkout or the node path contains anything but letters, digits and `._/+-`. A missing `config.json` is only a note.

What the unit does:

- It runs `node src/server/main.ts` from `~/.local/share/herdr-webui/app/current` when a release is installed, otherwise from your checkout, reads the config from `~/.config/herdr-webui/config.json` and restarts on failure after 3 s.
  After 5 failed starts within 60 s it gives up (a broken config must not loop). Then fix the cause and run
  `systemctl --user reset-failed herdr-webui` before you start it again.
- It is limited to 200 tasks and 1 GB of memory, and it sets `NoNewPrivileges` **on the app itself**. There is deliberately no file system sandbox: a
  terminal pane can run anything you can run, so a sandbox would only get in the way.
- Sessions you start from the browser are **separate units** (`herdr-webui-<name>-<8 hex>.service`). They survive a restart of the web UI and they
  do **not** get `NoNewPrivileges`, so `sudo` works in their panes.

### 6. Use it from a phone (HTTPS)

A phone needs HTTPS (to install the app on the Home Screen and for push). Put a reverse proxy **on your own network** in front of the service. The
service stays on its LAN address, the proxy terminates TLS, and the proxy's address goes into `allowedOrigins`.

Config on the machine that runs herdr-webui:

```json
{
  "host": "192.168.1.10",
  "allowExternalBind": true,
  "allowedOrigins": ["https://webui.example.lan"],
  "cookieSecure": true
}
```

- `host` is the LAN address of this machine (`0.0.0.0` also works). Any address that is not loopback needs `allowExternalBind: true`.
- `allowedOrigins` is what the browser types, with `https://` and no path. Its host name goes into the Host allowlist automatically.
- Restart the service after every config change: `systemctl --user restart herdr-webui`.

**Caddy** (on the other machine, `deploy/Caddyfile.example`):

```caddyfile
webui.example.lan {
    tls internal
    reverse_proxy 192.168.1.10:8787
}
```

WebSockets and the original `Host` header pass through by default. **Do not add `header_up Host`**: the app checks `Host` and `Origin`, and a
rewritten `Host` is rejected. `tls internal` uses Caddy's own certificate authority, so install its root certificate on your phone and computers.

**nginx** needs the WebSocket headers, the original `Host` and no buffering:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
    listen 443 ssl;
    http2 on;
    server_name webui.example.lan;
    # ssl_certificate / ssl_certificate_key here
    location / {
        proxy_pass http://192.168.1.10:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

**Tailscale** works the same way: keep `host` at `127.0.0.1` (no `allowExternalBind`), let Tailscale serve HTTPS in front of the loopback port, for
example `tailscale serve --bg 8787` (it needs HTTPS certificates enabled for your tailnet; check `tailscale serve --help` for your version), and put
the address it gives you (for example `https://<machine>.<tailnet>.ts.net`) into `allowedOrigins`.

**Only the proxy may reach the app port.** The proxy talks plain HTTP to the app on your LAN, so close the port to everyone else. With ufw:

```bash
sudo ufw allow from 192.168.1.20 to any port 8787 proto tcp   # the proxy's address
sudo ufw deny 8787/tcp
sudo ufw enable
```

With nftables: `sudo nft add rule inet filter input tcp dport 8787 ip saddr 192.168.1.20 accept`, then the same rule with `drop` for everyone else.

Then open the address on the phone, sign in and add it to the Home Screen: [First login and phone](First-login-and-phone.md).

### 7. Check that starting sessions works

Do this once with the **installed** service, because only there does the app run in its own cgroup, which is how it proves that a unit is its own.

1. Open the app and sign in. Click **new** in the sessions list, enter a directory and a name, and wait for the steps to finish.
2. Stop the session and delete it again.
3. The journal must show the create: `journalctl --user -u herdr-webui -o cat | grep '"event":"session_new"'` prints a line with `"code":"ok"`.

A `"code":"exists"`, `"failed"` or `"timeout"` instead means the lifecycle does not work on this machine: check cgroup v2, the user manager,
`sessionPath`, and look for leftover units (see [Troubleshooting](Troubleshooting.md)).

### 8. Update

Your herdr sessions keep running while the web UI restarts.

**With the wizard:** `deploy/setup.sh update`. It pulls only after you confirm (`--pull` confirms, `--no-pull` skips; a pull refuses a dirty checkout unless `--force`), builds the new commit into its own release folder and switches `app/current`, re-runs only the extras whose inputs changed, asks before it restarts the service, and checks that it serves the new build and that your login token is unchanged. [Setup wizard](Setup-wizard.md#update) has the details and the rollback.

**First upgrade to fixed releases.** Until the first `deploy` (or `update` with this version), the service keeps running from the checkout, and pulling the code alone changes nothing in the running service. Before that first deploy, note the running commit (`git rev-parse HEAD` in the checkout, or the version in `status`/Diagnostics): the first deploy has no `previous` release, so a failed first start returns to the checkout, which is already at the new code you pulled. The normal update is `deploy/setup.sh deploy` (builds `HEAD`, switches `app/current`, reinstalls the unit, restarts and verifies). `deploy/setup.sh deploy --no-restart` switches `app/current` only and needs a restart; on a first deploy it also tells you to run `deploy/install.sh` first, because the unit still points at the checkout.

**Upgrading from 0.6.x (0.6.0 or 0.6.1).** The two earlier 0.6.x releases share the same behaviour; only the logo and pictures, the agent install prompt and the version number differ, and they upgrade the same way. Both notice the new **Home** start page at `#/` and the new Settings tab **Providers & models**, keep their model behaviour (`modelDefault: unset`) until you choose a Relay default, and count replies without a recorded price as **N replies: price unknown** and never show `$0.00` for them, a total without a priced reply reading **Price unknown** (see [Setup wizard](Setup-wizard.md#update)). Upgrading rewrites nothing: pi now starts with `--provider P --model ID`, so a hand-written ref such as `anthropic/x` needs `openrouter/anthropic/x` when only an OpenRouter login exists. New provider records and test marks (`providers.json`, `provider-marks.json`) appear only when you use those features and are not in backups. Rolling back to 0.6.x (0.6.0 or 0.6.1) ignores `modelDefault` while it runs; if it drops it on a settings change, choose it again after upgrading. Your pi files (keys in `auth.json`, local connections in `models.json`) belong to pi and stay through a rollback. The full upgrade and rollback notes are under **Update** in [Setup wizard](Setup-wizard.md#update).

**Upgrading from 0.6.5 to 0.7.0.** Update as usual: `npm ci --ignore-scripts` installs the new packages, and `deploy/setup.sh update` runs it itself. New in 0.7.0: **Settings > Integrations**, which starts off (it opens no second port, writes no agent API file and leaves normal sessions, queues and alerts as they were until you turn it on), and **Load a text file…** in the **New assignment** dialog. Before going back to 0.6.5, turn Integrations off ([Rollback](Agent-API.md#rollback)).

**By hand:**

1. In the checkout: `git pull`, then `npm ci --ignore-scripts`, also when the lock file did not change: a release copies `node_modules` as they are.
2. If you use [teams](New-sessions-and-teams.md), run `scripts/deploy-team-setup.sh` **before** the restart, so the new server does not work with the old team script.
   If you use the [worker queue](Worker-queue.md), run `bash deploy/ideas/install.sh` (it installs the new `herdr-queue` CLI) **before** the team script and **before** the restart: an older installed CLI can lose a line while the server rotates the queue log. The order is: new CLI, then team script, then deploy.
3. `deploy/setup.sh deploy` builds `HEAD` into a release folder, runs `deploy/install.sh`, restarts and verifies. To control the switch and restart yourself: `deploy/setup.sh deploy --no-restart`, then `deploy/install.sh` if the output says the unit still points at the checkout, then `systemctl --user restart herdr-webui`; the new release runs only after that restart. A failed `deploy` switches back by itself; `deploy/setup.sh back` returns to the previous release. A running team reads the new lead rules only after the team script rewrote `.herdr-team/lead.md` (every `up` and `relaunch` does, also of a single worker) and the lead ran `/reload`.
4. Look at the `token_fingerprint` line of the journal (`journalctl --user -u herdr-webui | grep token_fingerprint`). It is the first 8 characters of a
   hash of your token hash. If it changed and you did not run `rotate`, someone replaced the token: see [Security model](Security-model.md).
5. If you installed the extras, run their installers again, because they install **copies**: `bash deploy/quota-guard/install.sh` and
   `deploy/ideas/install.sh`. Restart running pi sessions afterwards.
6. If you use container sessions and something in `deploy/containers/` changed, run `deploy/containers/build.sh` (and `deploy/containers/bridge.sh`
   for the Claude bridge) again, then stop and start the container sessions so they use the new image (the app does not compare image ids; see
   [updating the image](Container-sessions-setup.md#updating-the-image)).
7. A phone app that looks stale: close it and open it again.

**The queue log rotates.** The server rotates the worker queue log by itself when it grows: closed work moves into archive segments next to it (`queue/archive/<session>/NNNNNN.jsonl`) and the live log keeps the open work, the newest finished assignments and the holds, waits and asks. The service reads both, so history, missions and the queue page stay as they are; the installed `herdr-queue` CLI reads only the live log and must be installed first (step 2 above). The backup includes the queue log, its archive and the work log, but not the handed-in files; an older version cannot restore such a backup ([Backup and restore](Backup-and-restore.md)).

## pi and its add-ons

Neither wizard installs the optional packages and skills below, with one exception: the **web wizard** can install [pi](https://pi.dev) itself and three pi packages on their own install buttons, each after one confirm naming the exact version and source from the public registry: `pi-intercom` (needed for teams), `pi-claude-bridge` and `pi-ollama-cloud`. It can also connect a local OpenAI-compatible server or a custom endpoint (written into pi's `models.json`) and save an API key through pi's own login (kept in pi's `auth.json`). Nothing else below is installed for you. The project needs pi itself, and pi installs its own add-ons: `pi install <source>` adds one, `pi list` shows what you have, `pi update --extensions` reconciles them. The packages below are the ones the author runs. Only the first row is needed by a project feature; the rest give you the same working style.

| Package (`pi install ...`) | What it gives you | Needed for |
|---|---|---|
| `npm:pi-intercom` | the `intercom` tool and a `pi-intercom` skill: sessions send each other messages | **teams** (the lead and its workers talk through it; the team script refuses without it) |
| `npm:@tsubus/pi-superpowers` | skills: `brainstorming`, `writing-plans`, `executing-plans`, `subagent-driven-development`, `test-driven-development`, `systematic-debugging`, `verification-before-completion`, `requesting-code-review`, `receiving-code-review`, `dispatching-parallel-agents`, `using-git-worktrees`, `finishing-a-development-branch`, `writing-skills`, `diagnosing-superpowers`, `using-superpowers` | optional: the lead's way of working |
| `git:github.com/nicobailon/pi-subagents` | the `subagent` tool for delegating to specialist agents, and the `council-mode` skill | optional |
| `npm:@dietrichgebert/ponytail` | skills: `ponytail`, `ponytail-audit`, `ponytail-debt`, `ponytail-gain`, `ponytail-help`, `ponytail-review` (small-change mode and repo audits) | optional |
| `git:github.com/avpnusr/pi-memory-md` | memory across sessions and the skills `memory-init`, `memory-import`, `memory-digest`, `planning-with-files` | optional |
| `npm:pi-claude-bridge`, `npm:pi-ollama-cloud` | Claude (through Claude Code) and Ollama Cloud as model providers | the models of the team presets |
| `npm:pi-plan`, `npm:pi-aia-browser` | a read-only plan mode, and browser automation | optional |
| `npm:@narumitw/pi-statusline`, `npm:@monotykamary/pi-tps`, `npm:@firstpick/pi-extension-cd`, `npm:pi-logo`, `npm:pi-gh-dark-theme` | status line, tokens-per-second, directory switching, logo, theme | cosmetic |

What both setup wizards install for pi: the quota guard, usage exporter, budget guard and model switch (`quota`), the `herdr-ideas` and `herdr-queue` commands and their skills (`ideas`), and the ten team personas and `herdr integration install pi` (`team`, see [New sessions and teams](New-sessions-and-teams.md)). The web wizard can additionally install pi, `pi-intercom`, `pi-claude-bridge` and `pi-ollama-cloud` as described above. Everything else above you add yourself.

Two things to know:

- **Workers are normal pi sessions.** The team script starts each one as `pi` with its persona and the team protocol appended to the system prompt (`--append-system-prompt`), so the add-ons installed in your pi apply to the workers too. The one limit is the role's `--tools` allowlist: it hides every extension tool it does not name (that is why `intercom` is in every list).
- **Check the provider names.** The team presets name models such as `claude-bridge/claude-sonnet-5-6` and `ollama-cloud/glm-5.3-flash`. With a different set of providers, pi may not know such an id: a worker then fails to start (see [Known limits](Known-limits-and-untested-cases.md#teams)).

## Good to know

- **The token is the only login.** There is no user name. Never publish the service to the internet; a public proxy would need its own login in
  front (single sign-on or client certificates).
- Behind a proxy every request seems to come from the proxy, so the login rate limit is global: see [Security model](Security-model.md#login).
- With `cookieSecure: false` and an external bind or a plain `http://` origin the app prints a warning at start: the login cookie then travels
  without TLS.
- **Moving to another host:** `node src/server/main.ts backup` makes one encrypted file with your configuration, login and settings, and `restore` puts it on the new host: [Backup and restore](Backup-and-restore.md).
- **Uninstall:** (the wizard has no uninstaller) stop the sessions you started from the browser, run `systemctl --user disable --now herdr-webui`, delete
  `~/.config/systemd/user/herdr-webui.service` and run `systemctl --user daemon-reload`. Then delete the checkout, `~/.config/herdr-webui`,
  `~/.local/share/herdr-webui` and `~/.cache/herdr-webui`. If you installed the extras, remove `~/.pi/agent/extensions/quota-guard`, `~/.pi/agent/extensions/model-switch`,
  `~/.pi/agent/extensions/usage-export` and the `herdr-ideas` and `herdr-queue` commands. For container sessions see
  [the container uninstall](Container-sessions-setup.md#uninstall-container-sessions). pi's own files (`~/.pi/agent/auth.json`, `models.json`, its packages) are pi's and are not removed: use **Disconnect…** under **Settings > Providers & models** before deleting Relay if you want Relay's entries and local/custom provider names gone from pi, and `/logout` in pi for keys. Your herdr sessions are not touched.

## Settings

The keys you need for an install (all keys: [Configuration reference](Configuration-reference.md)):

| Key | Default | Meaning |
|---|---|---|
| `port` | `8787` | the port |
| `host` | `127.0.0.1` | the bind address; a non-loopback address needs `allowExternalBind: true` |
| `allowedOrigins` | `[]` | the `https://` addresses a proxy serves the app under |
| `cookieSecure` | `true` | `false` only for plain `http://` development |
| `herdrBin` | `~/.local/bin/herdr` | absolute path of the `herdr` binary |

## See also

- [Setup wizard](Setup-wizard.md)
- [Install pi and providers](Install-pi-and-providers.md)
- [Provider compatibility](Provider-compatibility.md)
- [Local models and offline use](Local-models-and-offline.md)
- [First login and phone](First-login-and-phone.md)
- [Configuration reference](Configuration-reference.md)
- [Security model](Security-model.md)
- [Troubleshooting](Troubleshooting.md)
- Deployment details and the residual risks: [deploy/README.md](../../deploy/README.md)
