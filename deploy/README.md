# herdr-webui: deployment

One local Node process (`src/server/main.ts`) as a `systemd --user` service. It talks to the herdr sessions of this host
(sockets and the `herdr` CLI) and shows them in a browser, including a live terminal per pane. One user, no multi-user mode.

## Requirements

- Linux with systemd (user instance), Node >= 22.18 (runs `.ts` directly, no build step for the server)
- `herdr` 0.9.5 (protocol 22) on the host, usually `~/.local/bin/herdr`
- npm for the frontend build

For the **session lifecycle** (new/start/stop/delete from the browser) two more things are needed:

- **Unified cgroup v2**: `/sys/fs/cgroup/cgroup.controllers` must exist. The app proves that a session unit is one **it** started
  (and not a unit of another request or of another user) with the cgroup plus `/proc`. Without cgroup v2 it cannot prove that and
  refuses to start a session with `failed` **before** any spawn, so nothing is left behind. The app warns at startup when the file
  is missing.
- **A running user manager**: `systemctl --user` must work (`systemctl --user is-system-running` must not answer `offline`); the
  sessions are transient units of the user manager. Without it `systemd-run` fails, the answer is `failed` and again nothing is left
  behind.

## The setup wizard (`deploy/setup.sh`)

The recommended way to install and to update. User-facing description with every option, consent token and exit code: [wiki, Setup wizard](../docs/wiki/Setup-wizard.md). What is different about it for someone who deploys:

- **The door** `deploy/setup.sh [install|update|status|adopt|deploy|back] [options]` is a thin bash script (the whole body in `main() { ... }`, so a pull that rewrites it cannot corrupt the running shell, under 100 lines). It refuses non-Linux, bash older than 4.4, root, `sudo`/`doas`/`pkexec` and a `HOME` that group or others can write to; resolves `node` (and `git`, `flock`) with the same trusted-binary rule as the wizard (absolute `PATH` entries only, the directory chain owned by root or you and not group/world-writable, the **real** path is executed, never in a container project root, the data dir, `dist` or `node_modules`); clears `NODE_OPTIONS`/`NODE_PATH`; takes the lock; for `update` runs `deploy/setup-pull.sh`; then `exec`s `node src/server/setup/cli.ts` (the wizard), or `node src/server/setup/release.ts` for `deploy` and `back`. `--help` is answered by the door itself.
- **The wizard runs on a fresh clone**: `cli.ts` imports only Node built-ins and a few app modules, so no `npm ci` is needed first (`npm ci --ignore-scripts` and the build are wizard steps). `main.ts` (`serve`, `init`, `rotate`) is not touched.
- **The lock** is `flock -n` on `~/.config/herdr-webui/.setup.lock` (opened append-only; the directory must be a real 0700 directory of yours). `flock` comes from util-linux; without it the door refuses and names the package. The lock file descriptor (fd 9) is inherited by the wizard, so the kernel releases the lock when the run ends, however it ends. Every other external command the door starts has fd 9 closed, so a background child can never keep the lock. `status` and `--dry-run` take no lock and write nothing.
- **What `install` checks afterwards.** When it started the service, the wizard verifies it (service active, the served page's asset references and script hash match the build the service runs — the current release's `dist/web`, or the checkout's before a release — the login token fingerprint, and each applied feature's own check, for containers the app's pre-flight with the configured image tag); a failure exits 3 and leaves what was applied in place. Adding features to a running install asks for a restart (`--no-restart` skips it).
- **No `--config-dir`.** The config directory has one source: the directory of `HERDR_WEBUI_CONFIG` (an absolute path), else `~/.config/herdr-webui`; `install`, `update` and `adopt` refuse any other location (exit 2). The unit pins `HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json`.
- **The `HOME` test seam.** Everything the wizard writes is under `HOME`, so a run with `HOME=<scratch dir>` (plus `XDG_RUNTIME_DIR=/run/user/<uid>`) is a safe rehearsal; `deploy/setup.test.ts` does exactly that against a fixture checkout with stub `npm`, `systemctl`, `herdr`, `pi` and `podman` (`deploy/setup.fixture.ts`; the pull rows use a local `git daemon`).
- **The pull block** (`deploy/setup-pull.sh`, sourced by the door for `update` only) is described on the wiki page: it runs git only when a pull will really happen (`--pull`); then the `.git/config` scan, the dirty-tree refusal, the remote pin (`remoteUrlSha256` in `install.json`, a loud warning when there is none), hardened git, fast-forward to exactly the shown commit; local-path remotes need `--no-pull`.
- The wizard **does not replace** `deploy/install.sh`, `deploy/quota-guard/install.sh`, `deploy/ideas/install.sh`, `scripts/deploy-team-setup.sh` or `deploy/containers/*.sh`; it runs them and checks the result. They keep working by hand as described below.

## Fixed-copy releases (`deploy` and `back`)

The live service runs from a fixed copy of one commit under `~/.local/share/herdr-webui/app/`: release folders in `releases/<12 hex>/` (a tarball checkout uses `t<UTC timestamp>`), relative links `current` and `previous`, and `release.json` (`v`, `commit` — 40 hex or null for a tarball, `source` — the checkout path, `builtAt`). The unit runs the link path `<app>/current/src/server/main.ts`; a running process keeps its own release folder after `current` moves. `app/`, `app/releases/` and each release folder are `0700`, `release.json` is `0600`, and only `current` and `previous` may be symlinks.

- **`deploy/setup.sh deploy [<commit>] [--no-restart]`** builds a commit (default `HEAD`) into its own release:
  1. For a git checkout, `git archive` of the resolved 40-hex commit (uncommitted files never get in; hardened git flags, `GIT_CONFIG_GLOBAL`/`SYSTEM=/dev/null`); a tarball checkout copies its tree without `.git`, `node_modules` and `dist`.
  2. `package-lock.json` must equal the checkout's and the checkout's `node_modules` must exist (and its hidden lock versions must agree); otherwise it stops with `run npm ci first`. Dependencies are copied offline into the release, as they are: run `npm ci --ignore-scripts` right before `deploy`.
  3. `npm run build` inside the release with `HERDR_BUILD_COMMIT=<40 hex>` (the copy has no `.git`); then `npm prune --omit=dev --ignore-scripts --offline --no-audit --no-fund` (a failure only warns and keeps the dev packages).
  4. `node <release>/src/server/main.ts check` loads all modules, checks `config.json` (missing is allowed on a fresh host) and `token.hash` (missing is allowed) and the release's `dist/web/index.html` and its `assets/*.js|css`, without listening or writing.
  5. Renames the temp folder to its final name, then moves `previous` (if there is an older current) and `current` by atomic renames.
  6. Unless `--no-restart`: runs the **new release's** `deploy/install.sh` (never uncommitted checkout files), `systemctl --user reset-failed herdr-webui`, restarts and verifies the service against that release's own `dist/web`. With `--no-restart` it stops after the link switch: no `install.sh`, no restart, no verify. The service keeps running the old release until the next restart; the output says `restart pending`. If the unit still points at the checkout (a first deploy without a restart), it says to run `deploy/install.sh` before the next restart, because a restart alone will not switch.
  - A failure before the switch removes the temp folder and leaves the live service untouched (exit 1). If `install.sh`, the restart or verification fails, it switches back by itself (to the old release, or to the checkout on a first deploy), restores the exact pre-install unit file (or removes a unit that did not exist), runs `daemon-reload`, `reset-failed`, restarts and verifies the old installation, then exits 3. If that rollback fails too it prints the two manual commands `systemctl --user reset-failed herdr-webui` and `systemctl --user restart herdr-webui`.
  - After a successful deploy it prunes releases, keeping the newest 3. It never deletes `current`, `previous`, or a release whose path appears in a running process's command line or working directory; invalid `release.json` releases are kept with a warning.
  - A reused release (same commit as an existing folder) is checked again before it is switched to; an id used by a different commit refuses.
- **`deploy/setup.sh back`** swaps `current` and `previous`, runs `reset-failed`, restarts and verifies the previous release. It does **not** run `install.sh` and does **not** reinstall or rewrite the unit: it assumes the unit already points at `app/current`. It is refused (exit 1) when there is no previous release, when `current` and `previous` are the same, or when either release has no valid `release.json`; if the restarted release fails verification it swaps back, restarts and verifies the release that was current, and exits 3 (or prints the two manual commands if that rollback fails too).
- **Broken `current`:** `deploy/install.sh` uses `app/current` whenever it exists. If it is not a symlink or lacks `src/server/main.ts` or `dist/web/index.html`, the installer stops with `not a usable release: run ... setup.sh back, or remove the link to run from a checkout` and **never** falls back to the checkout. Run `deploy/setup.sh back` to return to the previous release; if there is none, remove `app/current` and run `deploy/install.sh` from the checkout.
- **First upgrade from an install that ran the checkout:** nothing changes until the first `deploy` (or `update` with this version). Record the running commit first (`git rev-parse HEAD` in the checkout, or the version `status`/Diagnostics shows): the first deploy has no `previous` release, so a failed first start removes `current`, puts the previous unit back and restarts the checkout, which is already at the new code you pulled. Check out the recorded commit, run `npm ci --ignore-scripts && npm run build` and restart if you need the old version back. On a fresh host, the manual order is `npm ci --ignore-scripts`, `deploy/setup.sh deploy --no-restart`, `node src/server/main.ts init`, `deploy/install.sh`, `systemctl --user enable --now herdr-webui`.
- **Wizard integration:** `install` (core) and `update` build and switch a release (`releaseDeploy` with `--no-restart` in the plan); `update` then installs the unit and, after asking, restarts and verifies against the current release. Its rollback text is `deploy/setup.sh back` when a previous release exists; a first update without one prints the manual commands (`rm -f <app>/current`, checkout the previous commit, `npm ci --ignore-scripts`, `bash deploy/install.sh`, `reset-failed`, `restart`). `status` reads the version from the unit's `release.json` and warns `restart pending` when a valid release is current but the unit points elsewhere or the running process is in another folder. Diagnostics shows the running release's commit (`Server running`) and `current/release.json` (`Deployed`); a tarball release has no commit and reads as unreadable.

## Installation

The steps below are what the wizard does for the core install; you can still do them by hand.

```bash
cd /path/to/herdr-webui
npm ci --ignore-scripts          # packages for the release build
deploy/setup.sh deploy --no-restart   # builds HEAD into app/releases/<id>, switches app/current
node src/server/main.ts init     # creates the login token
```

The unit is installed below and runs `~/.local/share/herdr-webui/app/current` once that link exists (otherwise the checkout); `deploy/install.sh` is run after `init`. `deploy/setup.sh deploy --no-restart` builds a fixed copy and changes nothing in the running service.

`init` prints the token **exactly once** on stdout. Only a hash is stored, in `~/.config/herdr-webui/token.hash` (0600).
Put it into a password manager. A second `init` prints nothing; `node src/server/main.ts rotate` creates a new token
(see "Residual risks" for when it takes effect).

The settings of the web UI (the color palette, the push alert delay and the order of the sessions) live next to it in `~/.config/herdr-webui/settings.json` (written by the service, 0600);
it is global to the instance, so a palette, delay or order chosen on one device is the setting on all of them. A missing file is the normal first run (the
defaults, silently); a corrupt, oversize, unreadable or unknown-valued file gives the defaults plus one journal line without its content.

Config `~/.config/herdr-webui/config.json` (unknown keys are errors). **The values in the example are placeholders**: adapt the
paths and the origin to your machine, otherwise e.g. `https://hw.example.org` ends up in the allowlist.

```json
{
  "port": 8787,
  "host": "127.0.0.1",
  "herdrBin": "/home/you/.local/bin/herdr",
  "allowedOrigins": ["https://<machine>.<tailnet>.ts.net"],
  "cookieSecure": true,
  "sessionPath": "/home/you/.local/bin:/home/you/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin",
  "sessionNamePrefix": "",
  "systemdRunBin": "/usr/bin/systemd-run",
  "systemctlBin": "/usr/bin/systemctl"
}
```

- `port` (8787) and `host` (`127.0.0.1`): the bind stays on loopback. Other addresses only with `"allowExternalBind": true` (put TLS in front).
- `herdrBin`: absolute path of the `herdr` binary. The server spawns this binary (for its CLI calls) with a reduced environment
  (`PATH HOME USER LANG LC_* TERM XDG_RUNTIME_DIR XDG_CONFIG_HOME`), and `systemd-run`/`systemctl` (absolute paths from the
  config, never through `PATH`) for the sessions it starts.
- `allowedOrigins`: the `https://` address(es) under which a reverse proxy or Tailscale serves the app. The host part is
  taken over into the Host allowlist automatically (`allowedHosts` is only for special cases).
- `allowExternalBind` (false): bind to something other than loopback. Only with TLS in front.
- `cookieSecure` (default `true`): set to `false` only for plain `http://` development. Never change it behind HTTPS.
- `sessionPath` (default: the app's `PATH` plus `~/.linuxbrew/bin` when that directory exists - the default already contains it):
  the `PATH` inside the sessions the browser starts. Absolute directories joined by `:`, at most 2048 characters. It must contain
  the directories of the tools your agent launcher needs (for example `~/.local/bin`, `~/.linuxbrew/bin`, `/usr/bin`) (see "Secrets in web-started panes").
- `sessionNamePrefix` (default `""`): if set (`^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$`), every lifecycle operation (new, start, stop,
  delete) refuses names that do not start with it. The browser cannot change it and does not add it to suggested names.
- `systemdRunBin` (`/usr/bin/systemd-run`) and `systemctlBin` (`/usr/bin/systemctl`): absolute paths, never resolved through
  `PATH`. The app warns at startup if one of them does not exist.
- `ollamaKeyFile` (default unset = no Ollama meter, **no network call ever**): absolute path of a file that holds your Ollama API key (only the
  key, up to 4 KiB, printable ASCII, no whitespace inside; a trailing newline is fine). It is re-read on every fetch, so a rotated key works
  without a restart. Regular file only (a symlink or FIFO is refused); the app warns once if group/other can read it. Create it without
  printing the key: `(umask 077; jq -r '."ollama-cloud".key' ~/.pi/agent/auth.json > ~/.config/herdr-webui/ollama.key)`. The server sends the key
  only to `https://ollama.com` (redirects refused, and not at all if `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in its environment).
- `claudeCredentialsFile` (default unset = **no Claude usage poll, no network call to Anthropic, ever**): absolute path of Claude Code's own
  OAuth credentials file (on this host `~/.claude/.credentials.json`). The service only **reads** it: your own file, mode **exactly `0600`**,
  a regular file (a symlink or FIFO is refused), at most 64 KiB. It never refreshes the token, never writes to `~/.claude` and never logs it;
  the token goes only to `https://api.anthropic.com/api/oauth/usage` (redirects refused, a 10 s timeout, and nothing at all if
  `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in its environment). The file is read again on every poll, so a token Claude Code renews works
  without a restart. The poll is gentle: the first one 5 to 30 s after a start (and not before the newest reading in `claudeUsageFile` is
  5 minutes old), then every 5 minutes (+-10 %), plus one right after a known reset (+5 s, retries at +35 s and +65 s), never more than one
  request per 30 s. A 429, a 5xx or any other 4xx backs it off (1, 2, 4 ... minutes, at most 30 minutes, a `Retry-After` capped at 10
  minutes); each 401 or 403 in a row pauses the poll longer: 30 minutes, then 2 hours, then 6 hours for the third and every later one. A
  successful poll resets that escalation, and a renewed credentials file ends the current pause early once (until the next successful poll).
  The journal gets
  `claude_poll_state` with the state (`ok`, `no_credentials`, `token_expired`, `unauthorized`, `rate_limited`, `unavailable`),
  `claude_poll_failed` and `claude_creds_unusable` with fixed reasons only - never the token.
- `radiusKeyFile` (default unset = **no Radius meter, no network call to Radius and no provider failover, ever**): absolute path of a file that holds
  **only** your Radius API key (up to 4 KiB, printable characters, no whitespace inside; a trailing newline is fine). It must be a regular file
  (not a symlink or FIFO) of your own user, mode **exactly `0600`**. The service only **reads** it, on every attempt, so a rotated key works
  without a restart. It never reads the Radius key from `~/.pi/agent/auth.json` (that file holds other providers' keys too): copy the key into this file yourself.
  The key goes only to `https://radius.pi.dev`, with **GET** requests only (redirects refused, a 10 s timeout, and nothing at all if
  `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in its environment). The service only reads the plan credit; it never changes anything in your Radius
  account. The journal gets `radius_poll_state` with the state (`ok`, `no_key`, `unauthorized`, `rate_limited`, `unavailable`), `radius_poll_failed`
  and `radius_key_unusable` with fixed reasons only - never the key.
- `openaiAuthFile` (default unset = **no OpenAI meter and no network call to the provider, ever**): absolute path of the file with pi's OpenAI
  (ChatGPT) login, normally `~/.pi/agent/auth.json`. The service reads **only** the `openai-codex` entry of it: the file must be a regular file
  (**not** a symlink or FIFO) of your own user, mode **exactly `0600`**, at most 256 KiB. The token goes only to `https://chatgpt.com`, with **GET**
  requests only (redirects refused, a 10 s timeout, and nothing at all if `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in its environment). The service
  **never** refreshes the token (pi renews the login when you use it), never writes to the file and never logs the token; every other entry of the
  file and the refresh value are never read. The reading stays in memory (no file is written). The journal gets `openai_poll_state` with the state
  (`ok`, `no_credentials`, `token_expired`, `unauthorized`, `rate_limited`, `unavailable`), `openai_poll_failed` and `openai_auth_unusable` with
  fixed reasons only - never the token. The file is never mounted into a container session and never copied into a backup.
- `claudeUsageFile` (default `~/.cache/herdr-webui/claude-usage.json`): absolute path of the Claude usage cache the pi extension
  `deploy/pi-extension/usage-export.ts` writes. The extension takes the path from its own installation (baked by
  `deploy/quota-guard/install.sh`); the `HERDR_WEBUI_CLAUDE_USAGE_FILE` override is **gone**. The exporter is installed as a **copy**
  by that installer - never as a symlink into the working copy, so an agent that edits the repository cannot change the code every pi
  loads. Restart the pi sessions after the install (see "The quota guard" below).
- `pushSubject` (default unset): optional `https://` URL or `mailto:` address, the VAPID `sub` claim of the push notifications (at most 256
  characters). The default is the first `https:` entry of `allowedOrigins`; it is never your personal mail address, because the `sub` goes to
  Apple and Google. Without an `https:` origin and without this key the service starts normally, logs `push_unavailable` once and serves the
  app; only the push feature is off (see "Push notifications").
- `alertIgnoreSessions` (default `["webui-test-"]`): session-name **prefixes** whose panes never produce push alerts or activity-feed
  rows (the web UI's throwaway `webui-test-*` sessions must not buzz the phone during test runs). Each entry must match
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$` (like `sessionNamePrefix`), at most 20 entries; `[]` watches every session. No restart-sensitive
  interplay: the list is read once at startup like every other config key.
- `hideSessions` (default `["webui-test-"]`): session-name **prefixes** left out of the session list the browser shows, so the e2e
  throwaway sessions do not crowd the sidebar. Same entry form and limits as `alertIgnoreSessions`; `[]` lists every session. A link to a
  hidden session by name still opens it. Read once at startup.
- `teamSetupDir` (default unset): absolute, normalised path of a read-only copy of the bundled `team-setup/` directory (make it with `scripts/deploy-team-setup.sh`; the group-writable dev checkout itself is refused by the checks below). Without it the **Start a team** feature is off
  (the dialog shows no Team choice and a team start is refused with `bad_request`). With it, the service runs
  `<dir>/herdr-team-full.sh roles --json` for the role catalogue and `<dir>/herdr-team-full.sh up --session <name> --dir <dir> --roles <list>`
  for a start, always through `/usr/bin/bash` with an argument array. The directory is checked before **every** run (the catalogue call
  included):
  - every path component from `/` down to the directory must be owned by root or by the service user and must not be group- or
    world-writable; a root-owned ancestor with the sticky bit (like `/tmp`) is allowed;
  - `herdr-team-full.sh` and `lib/herdr-team-lib.sh` must be regular files (never symlinks) with the same ownership and mode rules;
  - `templates/` is walked recursively: every file and directory must be owned by root or by the service user, must not be group- or
    world-writable and must not be a symlink;
  - the persona files of the chosen roles (under the home directory) must belong to the service user only;
  - every directory of `sessionPath` (the PATH the sessions get) must be owned by root or by the service user and must not be group- or
    world-writable - **no sticky exception here**; a missing directory is skipped.

  A failed check turns the feature off: the catalogue answers with nothing and the journal gets one `team_unavailable` line with the fixed
  reason. The checks only defend against **other users**: the agents of the same user can edit the checkout.
- `teamAgentCap` (default 30): how many agents may run on the host, counted with the new team and its lead. An integer from 0 to 200; **0
  turns the guard off** (no cap). The count is approximate (it is the sum of the agents herdr reports).
- `HERDR_WEBUI_CONFIG` overrides the config path (the unit sets it to `~/.config/herdr-webui/config.json`).

Set up the service (writes only the unit file and reloads systemd, starts nothing):

```bash
deploy/install.sh
systemctl --user enable --now herdr-webui
journalctl --user -u herdr-webui -f
loginctl enable-linger $USER     # otherwise the service dies when you log out
```

`install.sh` writes the unit to run `~/.local/share/herdr-webui/app/current` when that link exists, else this checkout, wherever the script is run from. With a `current` link the unit keeps the link path, so a later deploy moves the code without rewriting the unit. It saves the replaced unit as `~/.config/systemd/user/herdr-webui.service.prev`. If `current` exists but is not a symlink or lacks `src/server/main.ts` or `dist/web/index.html`, it stops with `not a usable release: run ... setup.sh back` and never falls back to the checkout.
`install.sh` aborts if the build (`dist/web`) or `token.hash` is missing, if Node < 22.18, if `node` does not resolve to an absolute path, or
if the repo/node path contains anything but letters, digits and `._/+-` (spaces, `%`, `$`, `&` ... would be wrong in the unit).
A missing `config.json` is only a note with the next step (the service does not start without it). The unit is written to a
temp file first and then replaced atomically, so a failed installation leaves an existing unit unchanged.
The unit sets `PATH` (`~/.local/bin`, Node's directory, `/usr/local/bin`, `/usr/bin`, `/bin`), because user units get no login environment.
There is deliberately **no** filesystem sandbox (`ProtectHome` and friends): a pane can run anything the user can run, and a
sandbox would only get in the way. `NoNewPrivileges=yes` **is** set - on the app itself. It is **not** inherited by the sessions the
app starts: those are separate transient units of the user manager, started without the flag, so `sudo` works inside a
web-started pane (a `systemd-run --scope` would have inherited it - that is why the sessions are services, not scopes).
The price is a slightly weaker hardening of a service that runs as the same user anyway. A permanent error (e.g. a broken config)
stops systemd after 5 starts in 60 s (`StartLimitBurst`); afterwards `systemctl --user reset-failed herdr-webui` and start it again.

## The quota guard: two pi extensions

The quota guard (what it does is described in the README) is installed as two pi extensions for your own user. **The OWNER runs the installer; a test
never runs it against the real home** (every test runs it with `HOME` set to a temp dir).

```bash
cd /path/to/herdr-webui
bash deploy/quota-guard/install.sh
```

It installs two directories under `~/.pi/agent/extensions/`:

- `quota-guard/` - the guard: at the start of a turn it waits while the quota window of the provider of the current model is used up. **The wait IS the
  resume**: when the window is back, the turn runs by itself. With a `radiusKeyFile` configured and the failover setting on, it also **switches the
  session to the Radius twin of the same model id** when the current provider is over and Radius still has plan credit, and back when the setting
  says so.
- `usage-export/` - the exporter: it writes `claude-usage.json`.

Everything is **copied**, never a symlink into the working copy: an agent that edits the repository can then no longer change what every pi loads, nor
disable the guard's input. The paths are **baked at install time** from the server's own config (`HERDR_WEBUI_CONFIG`, else
`~/.config/herdr-webui/config.json`):

- `claudeUsageFile` from that config (default `~/.cache/herdr-webui/claude-usage.json`): the file the exporter writes and the guard reads;
- `ollama-usage.json` next to it (`<dirname(claudeUsageFile)>/ollama-usage.json`): the file the **server** writes for the Ollama limits and the guard
  reads;
- `radius-usage.json` next to it (`<dirname(claudeUsageFile)>/radius-usage.json`): the file the **server** writes for the Radius plan credit and the
  guard reads (the failover target). The path is baked like the others; an **older** installed guard without it keeps working and never switches
  to Radius;
- `settings.json` next to the config file (`<dirname(config path)>/settings.json`): the `quotaGuard` key the guard reads.

Because the paths are baked, **re-run the installer after you change `claudeUsageFile`** (or the config path).

**Re-run the installer after an update of the repository.** The `usage-export` extension imports `mergeWindows` from `src/shared/usage.ts`, and
the installer copies that file into both installations (the guard needs `parseClaudeUsage` from it): an update of the repository leaves the
installed copies stale. Re-running the installer refreshes them (the old copies keep working in the meantime).

**Restart every pi.** A pi loads the extensions when it starts, so the pis that are already running keep the old exporter in memory. Restart them (or
`/reload` them) after the install. **Do not start a pi while the installer runs**: it swaps the two directories within milliseconds, and a pi that
starts in between could load a half-installed extension.

### The new files

- `ollama-usage.json` is written by the **web server**, not by an extension. It holds numbers only: `{ "v": 1, "checkedAt": <ms>, "plan": "credits" |
  "legacy", ... }` (the credits, or the session and week windows). Mode 0600, the directory 0700. It is written for every `ok` reading (an unchanged flat
  balance refreshes `checkedAt`) and **never** for a non-ok state: a server that is down lets the old file age out, and after 15 minutes the guard
  stops waiting (fail open). **Without an `ollamaKeyFile` nothing is ever written and the Ollama agents never wait.**
- `radius-usage.json` is written by the **web server**, too (only with a `radiusKeyFile`). It holds numbers only: `{ "checkedAt": <ms>, "periodEnd":
  <ms>, "allowance": <USD>, "used": <USD>, "overflow": <bool>, "available": <USD>, "tierModels": [...] }`. Mode 0600. It is written for every `ok`
  reading and **never** for a non-ok state. **Without a `radiusKeyFile` nothing is ever written and no agent ever moves to Radius.**
- The `HERDR_WEBUI_CLAUDE_USAGE_FILE` override of the exporter is **gone**: the exporter writes the path that was baked at install time. If you
  still have the old symlink installation, it keeps working: a change of `deploy/pi-extension/usage-export.ts` in the repository reaches your pis
  **at their next start** through that symlink - until the installer replaces the symlink with a copy.

### The setting and the audit line

The guard reads the key `quotaGuard` from `settings.json`: `{ "on": true, "percent": 97 }` (the percent is 90, 95, 97 or 99). It is an ordinary server
setting: the switch in the web UI writes it and every device shares it. A change is audited like every other setting:

```json
{"event":"settings_change","key":"quotaGuard","on":1,"percent":97}
```

The guard also reads the key `quotaFailover` from the same file: `"off"`, `"return"` (the default) or `"stay"`. It says how a session that the guard
moved to Radius comes back: `off` = never switch, `return` = back to the old provider once it has room again, `stay` = stay on Radius until Radius
itself is over the limit. The web UI writes it under the percent chips of the quota guard row ("Do not switch", "Switch back when the quota resets",
"Stay on the other provider"); the audit line names the key and the mode:

```json
{"event":"settings_change","key":"quotaFailover","mode":"return"}
```

The guard parses the file itself and reads only the `quotaGuard` key, and only from a plain file of your own user that is not group- or world-writable.
A `settings.json` that was hand-edited and saved group- or world-writable is **ignored** by the guard (it then uses the default: on, 97 %), and the
switch in the web UI then has no effect. Let the server write the file.

### What the installer refuses (nothing is changed)

The installer checks everything **before** it touches anything, and it replaces only what it installed itself:

- a `quota-guard` or `usage-export` directory without the marker file `.herdr-webui-installed` (or a symlink): refused, nothing changed;
- `~/.pi/agent/extensions/usage-export.ts` that is a regular file or a directory: refused (your own copy would load twice);
- `usage-export.ts` that is a symlink to something else than this repository's `deploy/pi-extension/usage-export.ts`: refused, and the message says
  what to do;
- a path with unusual characters, a relative `HERDR_WEBUI_CONFIG`, a `config.json` that is not valid JSON or whose `claudeUsageFile` is not absolute:
  refused;
- Node older than 22.18, or a `node` that does not resolve to an absolute path: refused;
- an `extensions/package.json` that says `"type": "commonjs"`: refused (node would refuse the `.ts` modules);
- a staged entry that does not load: the install is aborted and the old installation stays.

The old `usage-export.ts` symlink is removed **only** when it points at this repository's exporter, and only after the two new directories are in place.
A failed move puts the old installation back.

### Undo

To remove the **guard** only (the copied exporter stays, so the Claude meter keeps working):

```bash
rm -rf ~/.pi/agent/extensions/quota-guard
```

To remove everything the installer put there:

```bash
rm -rf ~/.pi/agent/extensions/quota-guard ~/.pi/agent/extensions/usage-export
```

and restart the pis. Only those two directories are touched; the rest of `extensions/` is yours.

### The live check

The wait was proven with a real pi and claude-bridge: a **6-minute** wait at turn 0 and a 6-minute wait at turn 1 of a tool loop both continued normally
afterwards (the tool loop and the answer came through). A wait of hours (the 7-day window) rests on the Agent SDK documentation: tool calls of an SDK-type
MCP server are bounded only by `options.timeout`, effectively unbounded by default, and the bridge registers its server without a timeout. The fallback
"Claude waits at turn 0 only" exists in the code and is **unused** (`CLAUDE_TURN0_ONLY` is false). Details: [docs/live-quota-guard.md](../docs/live-quota-guard.md).

**What the check leaves behind.** The script removes its temp directory and the one Claude Code project directory under `~/.claude/projects` whose name
carries the run's token. Claude Code itself can leave more: a project entry for the throwaway cwd in `~/.claude.json` and possibly files under
`~/.claude/todos` and `~/.claude/shell-snapshots`. They are harmless (a temp path and a shell snapshot of a throwaway shell) and can be deleted by hand.

### The live check of the provider failover

The failover (a session that moves to Radius and back) is checked by the owner, because it moves real money: the step-by-step script is
[docs/live-provider-failover.md](../docs/live-provider-failover.md). It creates the key file, sets `radiusKeyFile`, re-runs this installer, restarts the
pis, checks that `radius-usage.json` appears with sane numbers, forces a switch with the guard percent at 90 %, and rolls back by setting the failover
to "Do not switch".

## Container sessions (optional): install order

Container sessions run a session's herdr, agents and `pi` inside a **rootless Podman container** with mounts only, **no network** of its own and an
**allowlist** proxy. Everything is opt-in: the unit and the install above are unchanged, and without a `containers` block in `config.json` there is
no option in the UI. The user-facing description, the config keys, the allowlist grammar and the residual risks are in the
[README, "Container sessions"](../README.md#container-sessions); the scripts and the asset layout are in [`containers/README.md`](containers/README.md).
The order matters (every step is run by you, as your user, no `sudo`):

1. **Prerequisites:** Podman 5 rootless, `newuidmap` (package `uidmap`), a rootless network helper (`passt`/`pasta` or `slirp4netns`), and cgroup v2 with
   `cpu memory pids` delegated to your user manager:
   `cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers`.
2. **The image:** `deploy/containers/build.sh` (needs the network once; prints the digest and the installed package list). Containers always run with `--pull=never`. The image carries `jq`, `/usr/local/bin/team-run.sh` and the label `herdr-webui.image-rev="2"`: **re-run `build.sh` after updating to a build with container teams** (a team refuses with the image text until the label is there; solo sessions keep working on the old image).
3. **The Claude token** (optional): `claude setup-token`, stored one line, mode `0600`, at `~/.config/herdr-webui/container-claude-token`. It expires: run
   `claude setup-token` again and overwrite the file.
4. **The key and the signing agent:** `deploy/containers/install-keys.sh` (creates the dedicated key pair, installs and starts
   `herdr-webui-signing-agent.service`, a sandboxed user unit), then register the printed **public** key at your Git host (`git.example.internal`) as a signing key and as a
   deploy key. **The key and the agent are shared by every container session**: register it only where you accept that, read-only deploy keys where no push is needed.
5. **The package tree** (optional, Claude and Ollama through pi): `deploy/containers/bridge.sh` (about 370 MiB under `~/.local/share/herdr-webui/container-assets/bridge`;
   supply-chain note in the README). It now builds **one tree** with `pi-claude-bridge`, `pi-ollama-cloud` and `pi-intercom` (with its `tsx` and esbuild's linux-x64 binary), read from your installed versions (`--from` is still the `pi-claude-bridge` dir; the other two are its sibling dirs). **Re-run it after updating to a build with container teams**; the config key stays `containers.credentials.bridgeDir`. **It fails closed:** it installs only from your `package-lock.json` (`npm ci`; every kept entry must be a registry tarball with an integrity hash) and **stops** when the lock is missing, cannot be used or `npm ci` fails (the old tree stays). Run `bridge.sh --unlocked` only if you accept dependency ranges resolved from the registry right now (it prints `UNLOCKED`); this replaces the earlier automatic fallback, because a silent fallback would put unpinned code next to the Claude token. A team refuses with the image text while `pi-intercom`, `pi-ollama-cloud` or `tsx` is missing from the tree.
6. **The config:** the `containers` block of `config.json` (the README has a worked example with `roots`, limits, the allowlist and a Git server on
   `git.example.internal:2222` with `allowPrivate`), then `systemctl --user restart herdr-webui`.
7. **Check:** `podman info --format '{{.Host.Security.Rootless}}'` (`true`), `podman image exists localhost/herdr-webui-agent && echo ok`, then the new session
   dialog offers **Run in a container**. `deploy/containers/smoke.sh` is an optional check of the image in a throwaway container (it also checks `jq`, `team-run.sh` and the image label).
8. **Teams in a container** (optional): needs steps 2 and 5 re-run as above, `teamSetupDir` set in `config.json` and the copy refreshed with `scripts/deploy-team-setup.sh`, and an OCI runtime of at least **runc 1.2.8 / 1.3.3 / 1.4.x** (`podman info --format '{{.Host.OCIRuntime.Version}}'`; **crun is refused**: no fixed version is known; a pre-release or distro-suffixed runc is refused too). `teamSetupDir` must have **exactly the deployed shape**: `DEPLOYED_FROM`, `herdr-team-full.sh`, `herdr-team-small.sh`, `lib/` (with exactly `herdr-team-lib.sh`), `personas/`, `specialists.json` and `templates/`: any extra entry refuses the team start (the dir is mounted read-only at `/opt/hw/team` and checked before every exec). The persona folder `~/.pi/agent/agents` (the files are copied into the team's home) must be owned by the service user and **not group/world-writable**: a folder created under `umask 002` (`0775`) makes the team container start fail with the journal line `container_refused` code `failed` and no reason; fix with `chmod 0755 ~/.pi/agent/agents`. Every refusal happens before anything is created and shows a fixed text (image/podman/root); the journal has `container_team_unavailable {what: oci|image|tree|teamdir}`.

   Config for team containers (inside `containers`, both optional): `teamLimits` `{ "memory": "8g", "cpus": 4, "pids": 4096 }` (defaults shown; same validator as `limits`; the lead and all workers share it) and `maxTeamSessions` (default `1`, integer 0 to 16, 0 = no team containers; the smaller of it and `maxSessions` binds). One team container can hold half the RAM of a 16 GB host: the app logs `container_team_ram_warning` once when the configured team and solo memory limits together may exceed the host RAM. **`--memory-swap` is now set equal to the memory limit on EVERY container (solo too)**: before, podman allowed as much swap again. The team's trust domain and residuals: [architecture note, section 12](../docs/container-sessions-architecture.md).

What you will see in `systemctl --user list-units 'herdr-webui-*'`: per container session the **container unit** `herdr-webui-<name>-<8 hex>.service`
(a transient unit that runs `podman run --rm ...` in the foreground, so stopping the unit stops and removes the container) and the **proxy unit**
`herdr-webui-<name>-<8 hex>-net.service` (bound to the container unit: it stops whenever the container unit stops, and is restarted if it crashes).
The proxy unit is `PartOf`/`BindsTo`/`After` the container unit, `Restart=on-failure` (about 1 s), `MemoryMax=128M`, `TasksMax=64`, sandboxed (`ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp`, `NoNewPrivileges`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`); its hex is derived from the session, the container unit's suffix is random. Leftover units are handled like the host sessions' (see "Leftover units" below); a container that outlives its unit
is removed by the app's startup reconcile. The proxy's refusal lines are in `journalctl --user -u 'herdr-webui-*-net.service'`.

Data the feature keeps under `~/.local/share/herdr-webui/` (all 0700 parents, host-owned): `session-backends.json` (which sessions are container sessions;
outside every mount), `container-sessions/<name>/` (the session dir the container writes), `container-agents/<name>/` (the agent home), `container-env/<name>.env`
(the token, 0600), `container-assets/bridge/` (the package tree), `signing-agent/` (the agent socket). **Uninstall:** delete the sessions in the UI, remove the `containers`
block and restart the service, `systemctl --user disable --now herdr-webui-signing-agent.service`, delete the unit file and the directories above,
`podman rmi localhost/herdr-webui-agent`, remove the public key at your Git host.

**Before you downgrade** to a build from before container teams: delete every **team** container session in the UI first (or stop the service and remove the `team` keys from `session-backends.json`). The old build does not know the `team` key, treats the file as **corrupt** and refuses **EVERY** container session (solo ones too) until the file is fixed. If you go back to a version before 0.4.1, delete `~/.config/herdr-webui/sessions.json` afterwards; that version ignores it, and a login you ended there can come back with the next update.

The same holds for the `stopScanned` key, which every container session start and stop writes: before going back to an older build (also with `setup.sh back`), stop the service and remove the `stopScanned` keys from `session-backends.json`. A running container session also gets the key when the service starts: stop all container sessions before the first deploy of this version; if a deploy switched back by itself, stop the service, remove the keys and start it again. Without container sessions nothing is written and nothing needs doing.

**Redeploying `team-setup/` while a team container exists:** `scripts/deploy-team-setup.sh` swaps the directory by rename and removes the old one, but a running container's `/opt/hw/team` mount still pins the OLD (now emptied) inode. There is exactly **one** exec per container, at session creation (a Start never execs), so two things can happen: (a) a redeploy in the few seconds between the container's `begin` and that exec makes **that start refuse** (the app compares the recorded dev:ino of the mount and of the host path right before the exec: `owner`, journal `container_team_exec_refused`, shown as a failed-team panel; fail-closed); (b) in a **running** team container the lead's `herdr-team status|relaunch|down` (`bin/herdr-team -> /opt/hw/team/herdr-team-full.sh`) finds the emptied old directory and fails until you **Stop and Start** the session: Start re-mounts the new directory and records it again (no delete needed). An already built team keeps running.

**Changelog (container teams):** the solo container home's `settings.json` now lists `pi-claude-bridge` **and** `pi-ollama-cloud` as plain absolute paths under `/opt/hw/bridge/node_modules/` (a team home adds `pi-intercom`); pi ignores a `file:` source (fixed in this release), and before this change solo Ollama models were missing in a container. The wire tokens `team` and `team_container` are retired: a team and a container can be requested together. The rebuilt `settings.json` also sets `radiusIntroShown: true`, so pi 1.9.1's first-run "Pi to Radius" intro animation and its authentication modal no longer appear (and swallow the first keystrokes) in every container session and team start.

**If the mode file is corrupt** the app refuses to start container sessions; a running container is stopped with
`systemctl --user stop herdr-webui-<name>-<hex>.service` (fix or remove `session-backends.json` first). **Never attach a host terminal TUI** to a container session
(`herdr --session <name>`): it could start a server for that session on the host.

## Creating and starting sessions from the browser

The browser can create a new session (name + directory), start a stopped one, stop one and delete one. The server does not run a
session as a child of itself; it starts a transient **service** of the user manager:

```bash
systemd-run --user --collect --quiet --unit=herdr-webui-<name>-<8 hex>.service \
  --property=Type=simple --property=KillMode=control-group --property=TimeoutStopSec=15s \
  --property=StandardOutput=null \
  --property=UnsetEnvironment=HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV \
  --setenv=PATH=<sessionPath> --setenv=HOME [--setenv=LANG] [--setenv=XDG_CONFIG_HOME] \
  -- <herdrBin> --session <name> server
```

- `LANG` and `XDG_CONFIG_HOME` are only passed when the app's own value is non-empty: `systemd-run --setenv=LANG` with an unset
  `LANG` would give the unit an **empty** `LANG` (C locale in every pane) instead of the user manager's value.
- The unit name is `herdr-webui-<name>-<8 hex>.service` (random suffix). The app only ever stops units whose name matches
  `^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}\.service$`, so it cannot stop a unit it did not create (`systemctl stop` would
  expand a glob).
- `KillMode=control-group` for these sessions is deliberate and documented: stopping a web-started session ends **all** of its
  processes (a terminal-started session behaves differently).
- The sessions are not children of the web app: they survive a restart of `herdr-webui.service` and they get the user manager's
  environment, not the app's (the user manager's own `SSH_AUTH_SOCK` - it points at herdr's own `herdr.sock.agent` - plus
  `INVOCATION_ID`/`JOURNAL_STREAM`, no `HERDR_*`).
- No sandbox properties and no `NoNewPrivileges` for these units: `sudo` works in a web-started pane.
- A new session needs a name that is not listed and not on disk; a start needs a stopped session; a delete needs a stopped session
  whose name herdr does not mark as `default`. With a `sessionNamePrefix` in the config, only names with that prefix may be used.

### Leftover units

`--collect` removes the unit when the session stops. A planned restart (`systemctl --user restart herdr-webui`) is **not** a
crash: on SIGTERM (or SIGINT) the app **refuses first, then drains**.

1. It sets a closing flag: every **new** lifecycle operation from the browser is refused with `busy` (the dialog shows the step as
   failed).
2. It closes the server, so no new connection and no new WebSocket upgrade is accepted; the open ones drain.
3. It waits up to **15 s** for the operations that are already running (a create with its cleanup, a stop) to finish. The unit's
   `TimeoutStopSec=20` leaves room for that drain.
4. A **second** SIGINT/SIGTERM during the drain exits at once - the running operation is then cut in the middle, like a crash.

A crash, a SIGKILL or that second signal in the middle of a create leaves a half-started session behind: a **running session without
a workspace** (the server runs, but there is no agent in it) and a session directory. Look and stop them by hand:

```bash
systemctl --user list-units 'herdr-webui-*.service'          # what is still there
systemctl --user stop 'herdr-webui-<name>-<8 hex>.service'   # one unit, exact name (no glob!)
herdr session delete <name>                                  # the leftover session directory
```

### Secrets in web-started panes

A web-started pane is **your interactive bash**: its startup files (`~/.bashrc`, `brew shellenv`, aliases for your agent launcher) decide
which launcher runs and with which `PATH` - `sessionPath` alone does not. If your agent launcher loads its secrets through a helper tool,
it may print a warning on stderr and start the agent anyway when it cannot find that tool, so a pane that looks alive never proves that the
secrets were loaded.

`sessionPath` still matters: it is the `PATH` of the session server and of every pane that has no brew in its startup files.
It must contain the directories of the tools your launcher needs; the default already adds `~/.linuxbrew/bin` when it exists. Verify once
on your machine: create a session from the browser, read the pane and check that your launcher shows no warning (compare with a
terminal-started session). Never print the secret values themselves.

## Auditing: the journal is the log

Every audited event is one JSON line on stdout, so it lands in your user journal (`journalctl --user -u herdr-webui`).
Logged: login ok/fail, logout, take/release/demote of a pane, fit-resize, stop/delete/close, prompt sent (without its text),
WebSocket refusals. Each line carries a short fingerprint (8 hex of sha256) of the cookie session, so you can tell the browsers apart.
The usage meters log only fixed reasons: `ollama_key_loose` (the path), `ollama_key_unusable` (`missing`, `not a regular file`, `larger than 4 KiB`, `unreadable`, `not a usable key`) and `ollama_fetch_failed` (`network`, `tls-verification-disabled` or an HTTP status). Never the key.
The **Radius poll** logs the same way: `radius_poll_state` (the state `ok`, `no_key`, `unauthorized`, `rate_limited` or `unavailable`), `radius_poll_failed`
(a fixed reason or an HTTP status) and `radius_key_unusable` (a fixed reason). Never the key.
**Never logged:** terminal bytes, keystrokes, pastes, prompt/rename/run-command text, the token, the cookie, query strings,
header values or herdr's stderr. The agents in the panes cannot edit the journal, so it is a trustworthy record.

The **session lifecycle** events are `session_new`, `session_start`, `session_delete`, `session_stop`, `session_stop_failed` and
`session_new_cleanup`, plus the refusals `session_new_refused`, `session_start_refused` and `session_delete_refused` (at most **one
line per second** per event and code, so a cookie cannot flood the journal). Their fields: the session name (`name`), the browser
fingerprint, the result code (`ok` or the error code), the failing step (`server`, `workspace`, `agent`, `done`) and the unit name
(`unit`); `session_new_cleanup` also carries the cleanup outcome. **Never** the directory, never terminal data.
At startup the service logs the first 8 hex of the sha256 of the stored token hash (`token_fingerprint`): if a token was
minted behind your back, the fingerprint in the journal changes (see "Residual risks").

The **reply box** (a prompt for an agent, see the README) logs one `prompt_sent` line per attempt with the fields `session`, `pane`,
`chars` (the length of the text) and `result` (`ok`, `blocked`, `not_found`, `bad_request`, `limit`, `failed` or `unconfirmed`). **Never**
the text itself: not in the journal, not in an error message, not in a log line. A refusal by the rate limit is not logged per message:
at most one `prompt_limited` line per minute. The result `unconfirmed` means the request was written but no answer came back: the prompt
may have been delivered, so the app never sends it again by itself. The reply box adds **no new file and no new config key**.

The **tab rename** logs one `tab_rename` line per attempt with the fields `session`, `tab`, `chars` (the length of the new name) and
`result` (`ok`, `not_found`, `exists`, `bad_request`, `limit`, `failed` or `unchanged`). **Never** the name itself: the field `label` is
refused by the audit filter, so it can never reach the journal. The **session order** logs one `settings_change` line with the fields
`key` (`sessionOrder`) and `count` (how many names): **never** the names. Both features add **no new file and no new config key**; the
order lives in the `settings.json` key `sessionOrder` next to the palette and the alert delay.

The **quick replies**, the **snooze**, the **quiet hours** and the **usage alert** are settings too, so they log `settings_change` lines with
the key and only fixed fields: `quickReplies` with `count` (how many replies, never their texts), `snooze` with `until`, `quietHours` with
`on` (1 or 0), `from` and `to` (never the time zone), `usageAlert` with `on` (1 or 0). A refusal of one of them carries the error ref
`settings:<key>` in the websocket, never in the journal.

The **quiet gate** and the **usage alert** add a few more events: `push_dropped` with the `why` `snoozed`, `quiet`, `usage_cap` or `budget`
(an alert that was dropped instead of sent), `push_sent` with `kind: usage` (a usage alert went out, one line per send), `quiet_check_failed`
(the quiet check itself broke - the alerts then go out, they are never silenced by a bug), `usage_alert_failed` (the usage alert broke) and
`snooze_clear_failed` (the snooze could not be written to the file when the logins were cleared, once per logout-all). The dropped lines and
the two failure lines are rate limited to one line per minute. These
features add **no new file and no new config key**: the four values live in the `settings.json` keys `quickReplies`, `snooze`, `quietHours`
and `usageAlert`.

The **team start** logs one `team_start` line per start with the fields `name`, `workers`, `started`, `failed` (how many roles did not
start), `reason` (`none`, `timeout`, `script_failed` or `stopped`) and `roles` (the role keys, comma separated). **Never** a path, an
argument line or a line of the script's own output. When the script cannot be used at all, the journal gets one `team_unavailable` line
with the fixed reason `dir`, `script`, `lib`, `templates`, `path`, `persona`, `tools`, `exec`, `parse` or `roles`. A start that is refused
before anything started (a name over 41 characters, a path outside the allowed characters, an existing `.herdr-team/state.json`, a tracked
`.herdr-team`, a foreign-owned entry, a git error, the agent cap or the hourly limit) leaves **no unit, no session and no budget spent**: it
is refused with `bad_request` (or `limit` for the cap and the rate) and the reason reaches the browser as a fixed token. The team start adds
**no new file in the config dir** and, for a host team, **no new config key** beyond `teamSetupDir` and `teamAgentCap` (a team in a container adds `containers.teamLimits` and `containers.maxTeamSessions`, see "Container sessions" above); the script writes its own
`.herdr-team/` into the **project** directory.

The **ideas list** (one list per session, see the README) logs one `idea_add` line with the fields `session` and `kind`, one `idea_set`
line with `session` (and `status` when the change set a status) and one `idea_drop` line with `session`. **Never** an item text and never a
note: the audit filter refuses the fields `text` and `note`. The list itself is written to the **data dir** `~/.local/share/herdr-webui/ideas`
(mode 0700, owned by the service user, never a symlink): one file `<session>.jsonl` per session (mode 0600) that only grows by appends.
There is **no config key** for it: the dir comes from the home directory alone.

The **purge** `herdr-ideas compact` (the owner runs it in a terminal) rewrites that file atomically and keeps the live items and the newest
30 done. It **refuses** when the fold skipped lines: "refused: <n> lines were skipped (broken or too long); run herdr-ideas compact --force
to drop them". With `--force` the skipped lines are dropped, and even then a broken file never becomes an empty one.

The **subscription** to a list is limited: at most **4 per second** per browser connection (a subscription folds a list, so a flood must not
freeze the server); over that the answer is `limit`. A connection may hold **4** subscriptions at once. The writes (add, set, drop) share
one per-login budget (2 per second, 30 per minute).

The **installer** `deploy/ideas/install.sh` (the owner's step) puts the `herdr-ideas` command and its pi skill into the home directory: it
**copies** the files (no symlinks into the working copy), it writes the wrapper `~/.local/bin/herdr-ideas`, the program directory
`~/.local/share/herdr-webui/ideas-cli` and the skill directory `~/.pi/agent/skills/herdr-ideas`, and it creates the data dir with mode 0700.
It **refuses** (exit 1, naming what it found, changing nothing) when the wrapper is not its own, when the program or the skill directory
was not installed by it, when the data dir is not a plain directory, when a source file is missing or when a path holds unusual characters.
A running pi needs a **restart** to load the skill, and the script must be **run again after an update of the repository**. The websocket
answers a write to a full list with the new error code `full` (the list is at its cap); every other refusal keeps the usual codes.

## Terminal sizes: fill mode and Take control

**Take control keeps the pane's size.** herdr's control stream always applies a `--cols`/`--rows` size to the pane, so before starting
one the server reads the pane's REAL current terminal size: `herdr pane process-info` → foreground pid → `/proc/<pid>/fd` →
`/dev/pts/<n>` (checked to be a character device) → `stty size` (Linux only, short-lived child, one attempt per control start). Only if
that fails does it fall back to the last size the server itself applied, then to a layout estimate. The `take_control`/`takeover` audit
lines carry `size_source`: `pty` (read from the pane), `applied` (last applied) or `estimate`.

**Fill mode resizes real panes.** With fill mode on (the default; `?fill=off` disables it in the browser), a grid cell or the single-pane
view holds the control lease underneath and resizes the REAL pane to exactly what its view shows, so the terminal fills the cell with no
cut rows or side gaps. With no herdr TUI attached nothing else is affected. With a TUI attached to the same session, the TUI draws the
resized pane cropped or padded (never reflowed) while a web view holds it; the size snaps back to the TUI's own within milliseconds of
the release. Fill is off on touch devices (coarse pointer) and on a narrow phone layout (below 720 px, one pane per screen); the single view
also needs a viewport >= 900 px.

## The history view

The **History** button of a pane (see the README) reads the pane's scrollback with herdr: source `recent_unwrapped` (the socket name has
an underscore; only the CLI flag has the dash), format `ansi`, 3000 lines. The server keeps only the colour codes (SGR) and drops everything
else, and the answer is capped at 768 KiB. There are **no new audit events** and **no new limits**: the same one read per pane per 2 s as
before.

## Tokens, sessions, "Log out all browsers"

- The token hash is read **once at startup**. The service refuses to start if the file or its directory has wrong permissions
  (0600/0700), belongs to someone else, is a symlink or is corrupt.
- `rotate` creates a new token; it takes effect after a restart of the service (`systemctl --user restart herdr-webui`).
  Until then the old token still works and the existing cookie sessions stay valid.
- Cookie sessions live 30 days. They are saved in `~/.config/herdr-webui/sessions.json` (0600, atomic; only sha256 hashes of the cookie ids and their expiry, tied to the token hash, at most 50) and survive a restart; a rotated token ends all of them. **"Log out all browsers"** ends every saved login, closes all open WebSockets and deletes every stored push subscription; **Log out** ends this browser. A logout that cannot be saved answers 500; when neither writing nor deleting works the server keeps retrying until one of them works.
- **Rolling back to a version before 0.4.1:** that version ignores `sessions.json`. After going back to one, delete `~/.config/herdr-webui/sessions.json`; otherwise a login you ended there can come back with the next update.

## Push notifications (optional)

The service can push an alert to a phone when the lead agent of a session needs the owner (see the README). Everything below is off until a
device subscribes in the browser.

**Two new files**, next to `config.json` in `~/.config/herdr-webui/`, both `0600` and written atomically:

- `vapid.json`: the VAPID key pair (RFC 8292). Created on the first start, never overwritten, never shown. The public key goes to the
  browser, the private key only to the sender.
- `push.json`: the device subscriptions (endpoint plus the two client keys). It is written only when a device is added, removed or pruned
  (at most 20 devices). A missing file is the normal first run; a corrupt one gives an empty store and one journal line without the
  content.

**`pushSubject`** is the optional config key for the VAPID `sub` claim (see the config list above). It defaults to the first `https:` entry of
`allowedOrigins`. If there is no such origin and no `pushSubject`, the service starts normally, logs `push_unavailable` once and the settings
row says the server is not set up for push.

**Outbound HTTPS.** The service makes outbound HTTPS requests to the push services of four hosts and to nothing else:
`fcm.googleapis.com`, `push.apple.com`, `updates.push.services.mozilla.com`, `notify.windows.com`. The systemd unit has **no** network
restriction (no sandbox of any kind), so these requests go out like any other; the firewall rules above are input rules and do not stop them.
With no subscribed device the service makes no push request at all. The endpoints are checked against that allowlist before a request is
made, so a hostile subscription cannot make the server talk to another host.

**The journal.** The push events are `push_add`, `push_remove`, `push_sent` (`kind`, `devices`, `ok`, `gone`, `failed`), `push_pruned`
(`count`), `push_dropped` (`why`: `viewing`, `cooldown`, `budget`, `bad_id`, `all_rejected`) and `push_unavailable` (`why`). Endpoints and
keys are never logged.

**`rotate` plus a restart empties the store.** `push.json` carries the fingerprint of the login token. After `rotate` and a restart the
fingerprint differs, the old file is ignored (the store is empty) and the journal says `push_store_ignored` with the reason `token changed`.
"Log out all browsers" deletes every stored subscription right away.

## Smoke test after the installation

Do this once under the **installed** unit: the app then runs in its own cgroup, and that is the only place where the proof that a
session unit is ours works. The app can look healthy while every "new" in the browser fails.

1. `systemctl --user start herdr-webui`, open the app in a browser and log in.
2. Create a session in the browser (name + directory), wait for `done`, then stop and delete it again.
3. The journal must show the lifecycle events:

```bash
journalctl --user -u herdr-webui -o cat | grep -E '"event":"session_(new|start|delete|stop)'
```

A successful create is a line with `"event":"session_new"` and `"code":"ok"`. Anything else (`"code":"exists"`,
`"code":"failed"`, `"code":"timeout"`) means the lifecycle does not work on this machine: read the line, check the requirements
above (cgroup v2, a running user manager, `sessionPath`) and look for leftover units.

## Access from a phone: reverse proxy with HTTPS

The app can stay on loopback, but in this setup it runs behind a **Caddy reverse proxy on another machine of the home LAN**, so it
binds to its own LAN address with `allowExternalBind: true`. `X-Forwarded-*` headers are **not** evaluated; the service checks
`Host` and `Origin` against its allowlist. The proxy must therefore pass the original `Host` through, allow WebSocket upgrades and
must not buffer. Always add the `https://` origin of the proxy to `allowedOrigins` and restart the service.

### App side (`~/.config/herdr-webui/config.json` on the machine running herdr-webui)

```json
{
  "port": 8787,
  "host": "192.168.1.10",
  "allowExternalBind": true,
  "herdrBin": "/home/you/.local/bin/herdr",
  "allowedOrigins": ["https://hw.example.lan"],
  "cookieSecure": true
}
```

- `host`: the LAN address of the app machine (use the machine's own address, not `0.0.0.0`: every interface would then reach the login page). A non-loopback host requires `allowExternalBind: true`.
- `allowedOrigins`: the origin the browser uses, i.e. the proxy's hostname with `https://`. The host part is taken over into the
  Host allowlist automatically, so the `Host` header the proxy forwards matches.
- `cookieSecure: true`: the browser talks HTTPS to Caddy, so the `__Host-hw_session` cookie is `Secure`. That is about the browser's
  connection; the hop between Caddy and the app is plain HTTP inside the LAN (see "Network" below).

### Proxy side (Caddy on the other machine)

`deploy/Caddyfile.example`:

```caddyfile
hw.example.lan {
    tls internal
    reverse_proxy 192.168.1.10:8787
}
```

- WebSockets and the original `Host` header pass through by default. **Do not** add `header_up Host`: the app checks `Host` and
  `Origin` against `allowedOrigins`, and a rewritten `Host` would be rejected.
- `tls internal` uses Caddy's internal CA for the LAN certificate; install that root certificate on the clients.
- A public reverse proxy (or `tailscale funnel`) is not this setup: the app is a shell on this host, so it must never be published
  to the internet. A public proxy would need an extra authentication layer (proxy SSO or mTLS) and HSTS.

### Network: only the proxy may reach the app port

On the app machine, allow the port for the proxy's address only and deny the rest (ufw, rules are evaluated in order):

```bash
sudo ufw allow OpenSSH                                       # first: enabling ufw must not lock you out of a remote machine
sudo ufw allow from 192.168.1.20 to any port 8787 proto tcp
sudo ufw deny 8787/tcp
sudo ufw enable
```

The same with nftables (this assumes an existing `inet filter` table with an `input` chain and a default deny policy; adapt the names to your ruleset):

```bash
sudo nft add rule inet filter input tcp dport 8787 ip saddr 192.168.1.20 accept
sudo nft add rule inet filter input tcp dport 8787 drop
```

Traffic between Caddy and the app is plain HTTP on the home LAN: accepted on a home network, but it is not encrypted and must not
leave the LAN. A client on the LAN that reaches port 8787 directly still needs the login token and a matching `Host`/`Origin`.

### Another proxy (nginx)

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    listen 443 ssl;
    http2 on;
    server_name hw.example.lan;
    # ssl_certificate / ssl_certificate_key here

    location / {
        proxy_pass http://192.168.1.10:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;                  # keep the original Host (Host allowlist)
        proxy_set_header Upgrade $http_upgrade;       # WebSocket
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_read_timeout 1h;                        # long streams and idle WebSockets
    }
}
```

In both cases restrict the access (LAN only, firewall above): the app is protected by the token only.

## Residual risks (deliberate, see the spec's threat model)

**Defended:** network and browser attackers (cross-site WebSocket hijacking, DNS rebinding, CSRF, stolen cookie, brute force) and a
hostile program in a pane that tries to attack the browser (no clipboard read via OSC 52, no `javascript:` links, names and titles
sanitized and capped, no `dangerouslySetInnerHTML`, `script-src 'self'` never relaxed). The perimeter is the loopback bind, the
Host allowlist, the exact `Origin` match on the WebSocket upgrade, the `__Host-hw_session` cookie (`HttpOnly; Secure; SameSite=Strict`),
the scrypt-hashed token, the login rate limiter and the connection caps. The bind is loopback by default; behind the LAN proxy it
is the app machine's LAN address, reachable only from the proxy machine (firewall above).

**Not defended:** any process running as the same user - including a prompt-injected agent in a pane. It can read and write
`~/.config/herdr-webui` (token hash, config), `dist/` and the unit file, drive herdr directly, and re-mint the token with
`rotate` plus a restart. This is *not* the same as in pi-command-center, where a restart visibly kills the running agents, so
that project can rely on the restart as an alarm. A restart of herdr-webui does **not** stop the herdr sessions (they run in their
own server), so a stolen token can be replaced quietly. The `token_fingerprint` in the journal catches a rotated token: compare it with
the value from the previous start; a changed fingerprint means the token was rotated. It does **not** catch a login planted in `sessions.json`,
which does not change the token hash or the fingerprint; for that, check the browser count next to **"Log out all browsers"** in the Account menu and
press **"Log out all browsers"** if the number is higher than you expect. Check the fingerprint after every update.

Further accepted limits:

- Behind the reverse proxy every request comes from the proxy's address (the app ignores `X-Forwarded-For` on purpose), so the
  per-IP login limiter acts as a global one: anyone who can reach the login can lock the owner out for 10 minutes (accepted risk
  L2; brute force against a 256-bit token is pointless).
- Pane content is shown raw. A prompt-injected agent controls everything in its pane, so whoever is logged in sees what that
  agent prints. The app never loads xterm's clipboard addon and swallows OSC 52 (the agent cannot read your clipboard).
- "Take control" is enforced on the server (observe children get no stdin), but any logged-in browser may take over a pane; the
  previous controller is demoted to observe and the takeover is audited.
- The token hash is read only at startup: overwriting the file alone does not help an attacker, but `rotate` plus a restart does.
- The service sets `NoNewPrivileges` on the app itself (the sessions it starts are separate units without the flag) but has no
  filesystem sandbox; it runs as the same user as everything else, and a pane can do what the user can do.
- **A stolen cookie gains nothing over today's shell**: with the cookie an attacker can create, start, stop and delete sessions -
  but all of that can already be done from a pane, and the app runs as the same user with the same rights. The cookie is not a
  privilege the attacker did not have before.
- **New sessions outlive a logout**: a session started from the browser is a unit of the user manager, so it keeps running after
  you log out (the same is true for the processes started in a pane today). Stop it explicitly if you do not want it.
- **A crash of the app in the middle of a create** can leave a half-started session behind (unit and session directory): the
  cleanup could not run because the app was gone. Such a session is visible in the list and can be stopped and deleted by hand
  (see "Leftover units").
