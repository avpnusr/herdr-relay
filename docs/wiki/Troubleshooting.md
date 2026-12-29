# Troubleshooting

> Find your symptom, see the likely cause, apply the fix. Start with the journal: `journalctl --user -u herdr-webui -f`.

## What it is

Most problems show up in one of three places: the **message the app shows**, the **journal** of the service (every sensitive action is one JSON
line, see [Security model](Security-model.md)), or the **journal of a container's proxy unit**. This page lists symptoms by area. If nothing here
fits, read the journal lines around the time of the problem; they name the event and a fixed reason, never your text.

## How to use it

Jump to your area: [starting the service](#the-service-does-not-start) · [logging in](#logging-in-and-reaching-the-app) ·
[the setup wizard](#the-setup-wizard) · [sessions and terminals](#sessions-and-terminals) · [creating sessions](#creating-sessions-from-the-browser) · [usage meters](#usage-meters-and-the-quota-guard) ·
[push](#push-notifications) · [providers, models and offline use](#providers-models-and-offline-use) · [backup and restore](#backup-and-restore) · [container sessions](#container-sessions) · [tests](#tests).

### The service does not start

| Symptom | Cause | Fix |
|---|---|---|
| `No login token yet. Run once in a terminal: ... init` | no `token.hash` | run `deploy/setup.sh web` to start in the browser, or `node src/server/main.ts init` (prints the token once) |
| `config file ... cannot be read` | no `~/.config/herdr-webui/config.json` | create it; `{}` is enough ([Configuration reference](Configuration-reference.md)) |
| `config file ... is not valid JSON` | a comma or quote is wrong | fix the file |
| `config: unknown key "x"` or `config: port must be ...` | a typo or a wrong value; the message names the key | fix that key |
| `config: host "..." is not a loopback address` | you bound to a LAN address | add `"allowExternalBind": true` and put TLS in front |
| it restarted 5 times, then stays stopped | systemd stops a broken service after 5 starts in 60 s | fix the cause, `systemctl --user reset-failed herdr-webui`, start again |
| it stops when you log out | no lingering | `loginctl enable-linger $USER` |
| it refuses to start because of the token file | `token.hash` or its directory has wrong permissions, another owner, is a link or is corrupt | restore `0600` on the file and `0700` on the directory; for a corrupt file or a link run `node src/server/main.ts rotate`, which replaces it with a new token |
| `deploy/install.sh` stops | `dist/web` or `token.hash` missing, Node older than 22.18, an odd character in the checkout path (only letters, digits and `._/+-` are allowed), or `app/current` exists but is not a usable release (not a symlink, or no `src/server/main.ts` or `dist/web/index.html`) | follow its message; for a broken `current` run `deploy/setup.sh back` (or remove the link and run `deploy/install.sh` from the checkout) |

### Logging in and reaching the app

| Symptom | Cause | Fix |
|---|---|---|
| "Login failed." even with the right token, for up to 10 minutes; the journal has `login_rate_limited` | the login rate limit; behind a proxy it is global ([Security model](Security-model.md#login)) | wait; check the token |
| You are signed out after a restart | the token was rotated (a new token ends all logins), or `sessions.json` was deleted, unreadable or from another token | sign in again; if you did not rotate the token, check the journal for `sessions_read_failed` |
| You lost the token | only a hash is stored | run `node src/server/main.ts rotate`, restart the service, use the new token |
| The browser asks for a setup code and **That code did not work.** | no login token yet, so the one-page setup gate is serving; wrong code (spaces and dashes are ignored, case does not matter) | type the code `deploy/setup.sh web` printed; there is no lock-out ([Setup wizard](Setup-wizard.md#unlock-the-browser)) |
| **The setup code has expired** | 60 minutes passed since `deploy/setup.sh web` wrote it | run `deploy/setup.sh web` again on the server for a new code, then press **I have a new code**; it reuses a release that is already built |
| **A login token already exists** | `token.hash` exists (setup was finished, possibly by someone else) | sign in with the existing token; if that was not you, run `node src/server/main.ts rotate` and restart the service |
| The token page closed before you saved the token | the token was only in the page's memory; `token.hash` is already written | run `node src/server/main.ts rotate`, restart, sign in with the new token, then press **Run setup again** to finish the wizard |
| **The server does not accept this address. Open the one the installer printed.** | the name or port in the browser is not the printed address or not in `allowedOrigins` | open the address the installer printed (`http://127.0.0.1:<port>`, or the `https://` address when you started with `--origin`; run the printed `ssh -L` command first on a remote server), or start with `deploy/setup.sh web --origin https://...` ([Setup wizard](Setup-wizard.md#start-it-on-the-server)) |
| **Could not reach the server. Try again.** | the service stopped or the connection dropped while claiming or confirming | check `systemctl --user status herdr-webui`, try again; if `token.hash` was already written, sign in instead |
| The browser shows `{"error":"misdirected"}` | the name you typed is not in `allowedOrigins` or `allowedHosts`, or the proxy rewrote `Host` | add the exact `https://` address; remove `header_up Host` (Caddy) or use `proxy_set_header Host $host;` (nginx); restart |
| Sign in always says "Login failed." with the right token, and the journal has no `login_failed` line | the scheme, host or port in the browser differs from the `allowedOrigins` entry (for example the entry says `http://` and you use `https://`), so the login request is refused before the token is checked | make them match exactly; restart |
| Login seems to work but you land on the login page again | on a plain-`http://` LAN address the browser may not keep a `Secure` cookie (`127.0.0.1` and `localhost` normally do; not verified in every browser) | use HTTPS, or `cookieSecure: false` **for a local test only** |
| The phone cannot reach the page | the proxy is not allowed through the firewall, or `host` is still loopback | see [Install](Install.md#6-use-it-from-a-phone-https) |
| `ws_refused` with `why:"too many connections"` | 20 browser connections are already open | close old tabs |

### Sessions and terminals

| Symptom | Cause | Fix |
|---|---|---|
| The list is empty | you have no sessions, or the service cannot run herdr | check `herdrBin` in the config; `herdr session list` must work as your user |
| A session shows **stopped** | its herdr server is not running | open the **⋯** menu of the row and choose **Start** |
| **Disconnected. This pane reopens read-only when the connection is back.** | the connection to the service dropped | wait; check the network or the proxy |
| **Stream closed (...)** with a **Reconnect** button | the stream ended (the pane closed, the session stopped, or the connection broke) | press **Reconnect**; if it keeps closing, read the journal |
| You cannot type | the terminal is read-only | press **Take control** ([Terminals](Terminals-fill-and-control.md)) |
| **Another browser controls this pane.** | someone (maybe your other tab) holds the lease | **Take over**, or release it there |

### Creating sessions from the browser

| Symptom | Cause | Fix |
|---|---|---|
| "A session with this name already exists, or the server could not start (see the journal)." | the name is taken, or the start failed | use another name; read the journal |
| "pi did not start; the new session was removed." | `pi` could not be started in the new session, often a `PATH` problem | check that `sessionPath` contains the directory of your `pi` launcher (usually `~/.local/bin`) |
| "The operation timed out." | a step took too long | try again; look for leftover units (below) |
| The journal says `session_new` with `"code":"failed"` right after you installed | no cgroup v2, or no running user manager | [Install](Install.md#1-check-the-requirements): `systemctl --user is-system-running` must not say `offline` |
| The pane says `pi: secrets not loaded` | your own pi launcher complains that a tool it needs (for example `sops` or `jq`) is missing | extend `sessionPath` to the directory of that tool; also check what your `~/.bashrc` does, because a pane is your interactive shell |
| A session is running but has no workspace | the app crashed or was killed in the middle of a create | stop it and delete it (below) |

**Leftover units.** Sessions you start from the browser are units named `herdr-webui-<name>-<8 hex>.service`. To look and clean up by hand:

```bash
systemctl --user list-units 'herdr-webui-*.service'
systemctl --user stop 'herdr-webui-<name>-<8 hex>.service'   # one unit, exact name, never a pattern
herdr session delete <name>                                  # the leftover session directory
```

### Usage meters and the quota guard

| Symptom | Cause | Fix |
|---|---|---|
| No Ollama meter ("Not configured: set `ollamaKeyFile` in config.json") | no key file configured | set `ollamaKeyFile` ([Configuration reference](Configuration-reference.md)) |
| Ollama shows a short text, not a bar | the key was refused, a rate limit, or the API is unreachable | the journal has `ollama_key_unusable` or `ollama_fetch_failed` with a fixed reason |
| No Claude meter ("No reading yet: install the usage-export pi extension") | the extension is not installed | run `bash deploy/quota-guard/install.sh`, then restart the running pi sessions |
| Claude shows `0% · reset` | the window's reset time has passed | the next reading arrives: a Claude reply, or the next poll (about every 5 minutes) |
| A reading is dimmed with an age | no recent Claude reply and no poll configured | normal; it updates when any pi session gets a reply, or every 5 minutes when `claudeCredentialsFile` is set ([Usage and quota](Usage-and-quota.md)) |
| The Claude numbers do not change while every agent is idle | no poll configured: `claudeCredentialsFile` is unset, so only the header path writes numbers | set `claudeCredentialsFile` ([Configuration reference](Configuration-reference.md)) |
| The journal has `claude_poll_state` with `"state":"no_credentials"` | the credentials file is missing, is not yours, is a link or a FIFO, is bigger than 64 KiB, or is not mode `0600`, or its content is not the JSON Claude Code writes | check the path in `config.json` and `chmod 600 ~/.claude/.credentials.json`; the poll re-checks every 5 minutes and as soon as the file changes |
| The journal has `claude_poll_state` with `"state":"token_expired"` | the token in the file is expired (or expires within a minute) | run Claude Code once so it renews the token; the poll notices the new file at once, otherwise it re-checks every 5 minutes |
| The journal has `claude_poll_state` with `"state":"unauthorized"` | the endpoint answered 401 or 403 | each 401 or 403 in a row pauses the poll longer: 30 minutes, then 2 hours, then 6 hours for the third and every later one. A successful poll resets that escalation, and a renewed credentials file ends the current pause early once. Check that Claude Code can use the subscription, or unset `claudeCredentialsFile` |
| The journal has `claude_poll_state` with `"state":"rate_limited"` | the endpoint answered 429 | the poll backs off (1, 2, 4 ... minutes, at most 30 minutes); the header path keeps working |
| The journal has `claude_poll_state` with `"state":"unavailable"` | the network failed, the endpoint answered 5xx or another client error, the answer was unreadable, or the usage file could not be written (the poller skips a usage file bigger than 8 KiB; the pi extension still overwrites it) | the header path keeps working; the journal line `claude_poll_failed` names the reason (`network`, `bad_body`, `write`) or the HTTP status. A repeated identical failure is logged **once** (the line appears when the reason or the status changes), so a quiet journal does not mean a healthy poll: look at the `claude_poll_state` line and at the state in the usage payload |
| The quota guard never waits | it fails open: no usage file, an old Ollama file (over 15 minutes), or no key file. Or the extension was installed after the pi started | restart the pi sessions; see [Usage and quota](Usage-and-quota.md) |
| The guard switch has no effect | `settings.json` was edited by hand and is group- or world-writable, so the guard ignores it | let the service write the file |

### The OpenAI meter

| Symptom | Cause | Fix |
|---|---|---|
| No OpenAI meter at all | no login configured: `openaiAuthFile` is unset, or pi was never signed in to OpenAI | set `openaiAuthFile` ([Configuration reference](Configuration-reference.md)); the journal shows `openai_poll_state` with the state `no_credentials` when the file or the entry is missing |
| The OpenAI meter is dimmed and says "OpenAI login expired: use pi with openai-codex to renew" | the login in the file is expired | open pi with the OpenAI provider once, so pi renews the login; the poll notices the new file at once, otherwise it re-checks every 5 minutes |
| The OpenAI meter says "openai login rejected" | the provider answered 401 | sign in again with pi (the ChatGPT login); each refusal in a row pauses the poll longer. Unset `openaiAuthFile` to turn the meter off |
| The OpenAI meter says "openai unavailable" | the network failed, the provider answered an error, or it refused the request because of the client (a 403) | the journal line `openai_poll_failed` names the reason or the HTTP status; a repeated identical failure is logged **once**, so look at the `openai_poll_state` line too. The other meters keep working |

### The provider failover (Radius)

| Symptom | Cause | Fix |
|---|---|---|
| No Radius card on **Usage & budget** ("Radius not configured: set `radiusKeyFile` in config.json") | no key file configured | set `radiusKeyFile` ([Configuration reference](Configuration-reference.md)); unset means no poll and no failover |
| The journal has `radius_poll_state` with `"state":"no_key"` | the key file is missing, is not yours, is a link or a FIFO, is bigger than 4 KiB, is not mode `0600`, or its content is not a key (printable characters, no whitespace inside) | check the path in `config.json` and `chmod 600 <file>`; the poll reads the file on every attempt, so a fixed key works at the next poll (within about 5 minutes) |
| The journal has `radius_poll_state` with `"state":"unauthorized"` | Radius answered 401 or 403 | each 401 or 403 in a row pauses the poll longer: 30 minutes, then 2 hours, then 6 hours. Check that the key is valid and can read the billing API, or unset `radiusKeyFile` |
| The journal has `radius_poll_state` with `"state":"rate_limited"` | Radius answered 429 | the poll backs off (1, 2, 4 ... minutes, at most 30 minutes) and keeps the old reading; after 15 minutes that reading is too old and the guard stops moving agents to Radius |
| The journal has `radius_poll_state` with `"state":"unavailable"` | the network failed, Radius answered 5xx or another client error, the answer was unreadable, or the usage file could not be written | the line `radius_poll_failed` names the reason (`network`, `bad_body`, `write`) or the HTTP status. A repeated identical failure is logged **once**, so a quiet journal does not mean a healthy poll: look at the `radius_poll_state` line |
| An agent did **not** move to Radius although its provider is used up | one of: no `radiusKeyFile`; no Radius reading or an older one than 15 minutes; the model has no Radius twin (the same model id must exist on Radius); Radius has no plan credit left; the failover mode is **Do not switch**; the guard is off | the reading must be at most 15 minutes old; the **Radius** block in **Settings > Quota** shows the credit. The model ids that exist on Radius today are `claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3`, `glm-5.3-flash` |
| An agent stayed on Radius although its old provider has room again | the mode is **Stay on the other provider**; or you picked Radius by hand (the guard never moves that session back); or the old provider is not yet under (threshold - 2) % | pick the model back by hand, or use **Switch back when the quota resets**; the switch home happens at the first turn of a prompt |
| The guard never reads the failover setting | `settings.json` was hand-edited and is group- or world-writable | let the service write the file |
| The switch is visible but the agent still waits | the switch to Radius failed (no twin, or the model could not be set) | the guard stays where it is and waits as before; check the model id in pi |

### Push notifications

| Symptom | Cause | Fix |
|---|---|---|
| The settings row says push is not set up on the server | no `https:` entry in `allowedOrigins` and no `pushSubject` | add an https origin or set `pushSubject`; the journal says `push_unavailable` |
| iPhone: "Add herdr to your Home Screen first, then open it from there" | a Safari tab cannot receive push | add it to the Home Screen and open it from there; iOS 16.4 or newer |
| Push does not work at all | push needs HTTPS | [Install](Install.md#6-use-it-from-a-phone-https) |
| The row shows **Off** after it worked | iOS deleted the subscription | tap **Alerts** again. The app never re-subscribes by itself |
| No alert although a session finished | you were looking at that tab (about the last minute), the wait before alerting (default 2 minutes), snooze, quiet hours, or the session matches `alertIgnoreSessions` | see [Notifications and activity](Notifications-and-activity.md) |
| No alert when the lead asks a question or a result needs your approval | those two alerts are off by default; push is off on the device; you were viewing the room's lead tab; or the alert is held by snooze or quiet hours (it is sent once when they end) | switch on **Alert when the lead asks a question** or **Alert when a result needs approval** in **Settings > Alerts**; see [Notifications and activity](Notifications-and-activity.md) |
| An alert tap does not reach the limit row or provider card | the row is missing (the page lands on the **Monthly limits** heading instead), or an older cached service worker is still running | reload the page and swipe the app away and open it once; see [Notifications and activity](Notifications-and-activity.md) |
| Alerts stopped after `rotate` and a restart | the push store is tied to the token and was emptied | subscribe again on each device |

### The setup wizard

The browser wizard and the terminal wizard use the same lock, plan and installers. The web wizard's messages and the terminal wizard's exit codes are both covered in [Setup wizard](Setup-wizard.md); the terminal exit codes are in [Setup wizard](Setup-wizard.md#exit-codes). The usual causes:

| Symptom | Cause | Fix |
|---|---|---|
| **Another setup run is going on. Try again when it is finished.** | the web wizard or `deploy/setup.sh` is changing something: one changing run at a time, and checks and plans are refused while it runs (they queue one after another otherwise, up to 4 at once) | wait for the progress box or terminal run to finish |
| **Next is closed until this is fixed:** ... | a blocking system check failed in step 1 (never root or sudo, Linux only, HOME, `XDG_RUNTIME_DIR`, config or data directory, HOME outside container roots, systemd user manager); other steps never close Next | fix what the row names (the **Copy** button copies its command) and press **Check again**; **Change this** jumps to the right step in the final check |
| **Run setup again** is missing, or `deploy/setup.sh web` says "Settings > System health > Status" | finished installs never open the wizard by themselves; there is no **Setup** tab | open **Settings > System health > Status** (also **Diagnostics** in the sidebar foot) and press **Run setup again**; an unfinished first-run draft opens the wizard once, right after the login with the setup code, and later Home shows **Finish setup** |
| An **Install ...** button fails, or **Test reply** / **Test tools** says **Failed**, **No answer in 60 s: check the provider, then test again**, **Login refused: sign in again**, **Model not found: choose another model**, **Not reachable: check that the provider runs and the network**, **No tool call: choose a model with tool support**, **Rate limit reached: wait, then test again**, **No credit left: add credit or choose another provider**, or **Failed: try this model in pi to see why** | npm or pi was not found; the npm registry or the exact version was unreachable; an extension package is not installed; the model is not in the latest list; the provider login expired; the test ran on a model without tool support; the provider is rate limited or out of credit; one test runs at a time, 10 s apart, 20 per hour, 60 s at most | read the message; install the package first, sign in again, choose a listed model, choose a model with tool support, wait for the hourly window or the rate limit, add credit; the page shows an exit code or a fixed test word, never your text or pi's error details |
| **Test reply** or **Test tools** says **Old result: test again** | the saved mark in `provider-marks.json` is older than seven days, or the login was refused last time | press the test again; saving a new key clears that provider's old marks |
| **Enter API key** says the key was refused | wrong folder (the service's HOME or pi agent dir), a symlink or a pi file others can write or another user owns, an `auth.json` others can read, a provider base URL changed in `models.json`, pi asked for more than a key, or the login changed while entering | read the fixed sentence; use the HOME the service runs with, `chmod 600 ~/.pi/agent/auth.json`, `chmod 700 ~/.pi/agent` and fix `models.json` as it says; a login already saved is only replaced after a second confirm |
| A row says Relay does not use the key from the environment and asks for `/login` | a provider key exists only in the environment of the Relay service; Relay does not read provider keys and cannot pass them to pi | save it in pi: press **Enter API key** or type `/login <id>` in pi and paste the key; press **Check again** |
| **Disconnect…** left the provider in pi, or a local connection cannot be removed | the entry has fields nobody recorded or the connection was added by hand; Relay removes nothing for a connection it did not write. A file changed while the panel was open asks you to open it again | for an **Added by hand** entry edit `models.json` or use `/logout` in pi; for a Relay connection press **Manage connection** and **Disconnect…** again; a confirm warns before hand-added fields in a Relay entry are removed too |
| **A server on the network or the internet is refused** | `http://` is allowed only on this computer or the network; link-local, metadata addresses and Relay's own port are refused; one host name must resolve to one class only | use `https://` for a public server and the real host or address; do not point Relay at its own port; see [Local models and offline use](Local-models-and-offline.md) |
| **Preview** refuses pi's `models.json` (comments, invalid JSON, symlink, readable by others) | Relay never writes through a symlink, never deletes comments and needs a private `0600` file | add the shown block to `models.json` by hand, make it yours with mode `0600`, remove the symlink, then press **Check again** |
| **The server wants a key, so Relay cannot read its model list. Type the model id by hand.** | **Find models** sends no key, no proxy and follows no redirects | type the model id under **Model id**, connect, and enter the key on its row afterwards |
| A prompt fails with `ECONNREFUSED 127.0.0.1:<port>` and, once pi has given up, the room says **Reply failed: the provider could not be reached. Check that it runs and the network, then send again.** (with the number of tries when there were several) | the local server is stopped, on another port, or bound to another address; pi retries for a short time and gives up; it does not switch to another provider | start the server, check the address in **Manage connection**, and send the prompt again; a failed prompt is not queued |
| A pane prints `fd not found. Downloading...` or `ripgrep not found. Downloading...`, or startup reaches `github.com` and `pi.dev` | pi 1.12.0 checks `pi.dev` at every start and downloads missing `fd` and `rg` from `github.com` into `~/.pi/agent/bin`, even with a local model | install `fd` and `ripgrep`, then set `PI_OFFLINE=1` (or `--offline`) where pi starts; see [Local models and offline use](Local-models-and-offline.md#what-pi-contacts-at-every-session-start) |
| `PI_OFFLINE=1` in the `herdr-webui` unit does not reach panes or team agents, and startup still reaches `pi.dev` | Relay passes only an allowlist of variables to sessions (`PATH`, `HOME`, `USER`, `LANG`, `TERM`, `XDG_RUNTIME_DIR`, `XDG_CONFIG_HOME`, `LC_*`); there is no Relay config key for offline mode | export `PI_OFFLINE=1` in the startup file of the shell that panes use (for example `~/.bashrc`), or in your pi wrapper; Relay's own model probe, setup checks and key helper already run with `--offline` / `PI_OFFLINE=1` |
| A pane prints `fd not found. Offline mode enabled, skipping download.` | offline mode is on and the tool is not in `~/.pi/agent/bin` or on `PATH`; pi continues without it | install `fd` (Debian's `fd-find` provides `fdfind`) and `ripgrep` if you want those tools |
| A container team is refused while a Relay default model is chosen | containers cannot choose models; the refusal names this | choose **Keep the current model mix** in **Settings > Providers & models**, then start the team |
| After upgrading, existing teams still start on their old models and Settings shows **Keep the current model mix** | an existing install keeps `modelDefault: unset` until you choose | expected; choose a default if you want one; see the upgrade notes in [Setup wizard](Setup-wizard.md) |
| After rolling back to 0.6.x (0.6.0 or 0.6.1), the Relay default no longer applies, or key/connection controls are gone | 0.6.x ignores `modelDefault`; keys in pi's `auth.json` and connections in `models.json` stay, but 0.6.x has no form or **Manage connection** to change them; `providers.json` and `provider-marks.json` stay ignored | choose the default again after upgrading if 0.6.x dropped it on a settings change; use pi's `/login` and `/logout` for keys, or upgrade briefly to disconnect; see [Setup wizard](Setup-wizard.md) |
| **Sign in** cannot start, or the test session fails with `forbidden` | `sessionNamePrefix` is set, so the wizard's `setup-<8 hex>` sign-in session and `setup-check-<8 hex>` test session are refused | do the sign-in in a terminal (`/login <id>` in pi) and press **Check again**; or remove the prefix for setup |
| **Finish securing** is not shown | the login cookie is already limited to https, the access mode is not Tailscale or a same-host proxy, or you are not signed in at the new https address yet | open the address the step links, sign in there with your token, then press **Finish securing** and **Apply** |
| The progress box says **The last Apply did not finish.** | a run was interrupted, or the old configuration could not be put back | press **Restore the previous configuration**: it puts `config.json` and `install.json` back as they were before that Apply and restarts. The `config.json` it replaces is first saved next to it as `config.json.bak-<UTC stamp>`, so edits you made by hand since then are not lost (only the newest 5 copies are kept). Installed packages, extensions, files and images stay |
| A rerun says **delete these container sessions first** | container sessions are recorded in `session-backends.json` (or the file cannot be read), so container sessions cannot be turned off | delete the container sessions first ([Container sessions](Container-sessions.md)) |
| A rerun refuses a hand-made install | `config.json` or the unit exists without `install.json` | run `deploy/setup.sh adopt` first |
| `setup: another setup is running` | a second run holds the lock `~/.config/herdr-webui/.setup.lock` | wait for it to finish; the lock goes away when the run ends, also when it was killed |
| `setup: ... must be a real directory of yours with mode 0700` | the config directory has other permissions or is a symlink | `chmod 700 ~/.config/herdr-webui`, or fix the link |
| `setup: node: writable_dir` (or `relative_path_entry`, `forbidden_dir`) | the first `node` on your `PATH` sits in a directory others can write to, or `PATH` has a relative entry | fix the directory permissions or the `PATH`; the door never uses such a binary |
| `--yes (or a non-TTY run) needs an existing login token or --token-file PATH` (exit 2) | an unattended install without a token | run `node src/server/main.ts init` once in a terminal, or add `--token-file PATH` |
| `refused: ...` and exit 2 on an installed host after `install --yes --features X` | nothing new would be applied because the consent token of X is missing | add `--accept-risk <token>` (the text names it) |
| `HERDR_WEBUI_CONFIG` is refused (exit 2) | `install`, `update` and `adopt` only work on `~/.config/herdr-webui` | unset it, or use a scratch `HOME` for a rehearsal (`status` and `--dry-run` accept it) |
| `--token-file` is refused (exit 2) | the path is relative, its directory is missing or not a 0700 directory of yours, or the file already exists | create the directory with mode 0700 and pass a new file name |
| exit 3 and `Failed:` in the report | a non-core feature failed, was skipped by a blocking check, or was dropped because its consent token was missing; or, after an `update` or `install`, the **final verification** failed (the service not active, another page served, no answer within the bounded poll, a changed token); after `deploy`/`back`, the switch restarted but verification failed (it switches back by itself, or the rollback failed and prints two manual commands). The text is in the report | fix the cause and run `deploy/setup.sh install` again: it adds only what is missing; after `deploy`/`back` read the `Failed:` and `Manual steps:` lines |
| `update` says the checkout has local changes | uncommitted files in the checkout | commit or stash them, or pass `--force` |
| `update` refuses to pull: the remote is a local path or a helper transport (`name::address`), or differs from the recorded one, or the checkout's `.git` is not a plain directory or has a `commondir` or a symlinked/non-directory/non-empty/unlistable legacy remotes/branches folder, or `.git/config` sets something that can run a program (such as a `protocol.allow` setting, or a remote whose name contains a colon), or the index holds a gitlink (mode 160000) | the hardened pull refuses it | use an `https://`, `ssh://` or `git://` remote, review `.git/config` and the checkout's `.git` folder, or pull by hand and pass `--no-pull` |
| `status` says `restart pending` | a release was deployed with `update --no-restart`, `deploy --no-restart` or a declined restart, or the running process is still in another folder | restart the service (`systemctl --user restart herdr-webui`); on a first deploy where the unit still points at the checkout, run `deploy/install.sh` first |
| `deploy/setup.sh deploy` says `package-lock.json differs` or `no node_modules` | the checkout's lock file does not match its installed packages, or `node_modules` is missing | run `npm ci --ignore-scripts` in the checkout, then deploy again |
| `deploy/setup.sh deploy` exits 3 | the new release did not start or verify; it switched back by itself, or the rollback also failed and printed `Manual steps:` | read `Failed:`; if `Manual steps:` names `systemctl --user reset-failed herdr-webui` and `systemctl --user restart herdr-webui`, run them |
| `deploy/setup.sh back` refuses | no previous release, `current` and `previous` are the same release, or one has no valid `release.json` | deploy a good commit; `back` cannot go back from the first deploy |
| `deploy/setup.sh back` leaves the unit unchanged | `back` swaps `app/current` and `app/previous` and restarts; it does **not** run `install.sh` or reinstall the unit | if the unit does not point at `app/current`, run `deploy/install.sh` from the checkout |
| `deploy/setup.sh deploy --no-restart` says the unit still points at the checkout | first deploy: the unit has not been switched to `app/current`, so a restart alone would run the checkout | run `deploy/install.sh`, then `systemctl --user restart herdr-webui` |
| `update` prints `remote.origin.url changed since it was pinned: NOT re-pinned` | the remote URL differs from the one recorded in `install.json` and you did not pull (the pin is never changed silently; a pull is refused while the URL differs) | check the URL (`git remote get-url origin`), then `deploy/setup.sh update --no-pull --repin-remote` (the door skips the pull and the pin comparison for it) |
| `update` stops with a loud finding that the login token changed | `token.hash` differs from the fingerprint recorded at install time: someone replaced it, **or** you ran `rotate` | if you ran `rotate`: `deploy/setup.sh update --accept-token-change`. If not, treat it as a security finding ([Security model](Security-model.md)) |
| `update` reports a feature as missing and prints `install --features <id>` | the artifact the install recorded is gone | run that command; the update never reinstalls a missing feature itself |

### Providers, models and offline use

Feature pages: [Provider compatibility](Provider-compatibility.md), [Install pi and providers](Install-pi-and-providers.md) and [Local models and offline use](Local-models-and-offline.md).

| Symptom | Cause | Fix |
|---|---|---|
| A provider test or a prompt fails with `ECONNREFUSED 127.0.0.1:<port>` (and a saved test says **Not reachable**) | a local server is not running, or uses another port or address; pi retries briefly and gives up without switching to another provider | start the server; check the address under **Manage connection**; test or send the prompt again |
| A test fails with **No credit left: add credit or choose another provider** or **Rate limit reached: wait, then test again** | the provider returned a fixed refusal class; Relay never shows or logs the provider's text | add credit or choose another provider; wait for the rate-limit window and test again |
| **Enter API key** is not there, or the browser refuses plain `http://` from another computer | the page is not on a secure address (only `https://` or a browser on the Relay computer itself counts), or the row is not OpenAI, Anthropic, OpenRouter or a Relay local/custom connection | open `https://` through a proxy on the Relay computer or use a browser on that computer; use **Sign in** on other providers; for Claude Code the `claude` program holds the login |
| **Test tools** is not offered and the row says **Tool support not verified** | a provider that only your installed extensions know: Relay can test a reply with those extensions but not tool support | expected; use a provider Relay knows for tool tests, or test tools in pi |
| A provider row reads **Login not verified** or **Set up in pi** | extension, custom or Relay local/custom providers do not report pi's saved login state; **Set up in pi** means a custom provider has a key | sign in if the provider needs it, then press **Test reply**; a passed reply is the only proof that a provider answers |
| A connected local/custom model does not appear in the list | pi's model list was not read (**Model list not read**), the server needs a key, or the file changed | press **Check again**; if it lists no models, save the key on its row or with `/login`; see [Local models and offline use](Local-models-and-offline.md) |
| **Disconnect…** refuses or is not shown | a local/custom connection pi lists but Relay did not write is **Added by hand**; Relay never removes it | edit pi's `models.json` or use a key you control; a connection Relay wrote has **Manage connection** |

### Backup and restore

| What you see | Likely cause | Do this |
|---|---|---|
| `wrong passphrase or damaged file` | the passphrase is wrong, or the file is damaged. The text is the same on purpose | try the passphrase again; copy the file again (check the size) |
| `this backup is from a newer version` | the file was made by a newer build | update the checkout on this host |
| `the service answers on port N: stop it first` | the service (or another program) listens on that port | `systemctl --user stop herdr-webui`; if it is another program, `--skip-service-check` |
| `HERDR_WEBUI_CONFIG points elsewhere ...` | the variable is set, so the service would not find the restored files | unset it, or use `--dry-run` |
| `existing files, use --force` | targets already exist | check the list; `--force` keeps `.pre-restore-<stamp>` copies of the old files |
| `NOT restored: ... copy it by hand` in the output | a key file would sit outside the config directory and does not exist yet, or on a hidden path, or behind a symlink or a directory others can write | copy that file yourself |
| `output exists, use --force` (backup) | the target file exists | choose another name or use `--force` |
| `passphrase file must be a regular file of yours with mode 0600` | `--passphrase-file` points at a link, another owner or a wrong mode | `chmod 600` your own regular file |
| a restore stopped half way | a write failed; nothing is rolled back | read the printed list of written files, fix the cause, run the same command again with `--force` |

More: [Backup and restore](Backup-and-restore.md).

### Container sessions

The pre-flight messages (the dialog shows no checkbox, only one line) are in
[Container sessions: setup](Container-sessions-setup.md#if-the-dialog-does-not-offer-the-box). More:

| Symptom | Cause | Fix |
|---|---|---|
| "This session name is too long for a container session." | the socket path budget: data directory length + 45 + name length must be at most 107 | use a shorter name, see [session names](Container-sessions-daily-use.md#session-names) |
| "This folder is not allowed for container sessions." | outside `roots`, or a forbidden folder | [which folders are allowed](Container-sessions-daily-use.md#which-folders-are-allowed) |
| "The container image is missing or too old for this feature." (team) | the image lacks the label `herdr-webui.image-rev=2`, or the tree lacks `pi-intercom`, `pi-ollama-cloud` or `tsx` | run `deploy/containers/build.sh` and `deploy/containers/bridge.sh` again |
| "Podman (or its OCI runtime) is missing or too old on the server." (team) | runc below 1.2.8 / 1.3.3 / 1.4.x, or crun | update runc; crun is not accepted for teams |
| A **team** container fails to start with a generic failure (journal: `container_refused` with code `failed`, no reason) | `~/.pi/agent/agents` (or a persona file in it) is writable by group or others, for example created under `umask 002` | `chmod 0755 ~/.pi/agent/agents` (and `chmod 0644` on the files); the folder must belong to the service user |
| A container team fails with "script failed" after the session exists | the script ran inside the container (project already has `.herdr-team/state.json`, a tracked `.herdr-team`, ...) | clean up in the project, or use another folder |
| "The container session limit is reached." | `maxSessions` counts stopped container sessions too, so stopping one does not free a place | delete one you no longer need, or raise `maxSessions` |
| "The project's .git folder changed or redirects git ..." | the git guard found a `.git` change, a nested repository problem, a bare layout, an invalid `.git` layout or a tree it could not check within the limits | [what the git guard does](Container-sessions-daily-use.md#what-the-git-guard-does) |
| "The container mode file is unreadable." | `session-backends.json` is corrupt | prefer to fix it: removing it also loses the git baselines and marks. The full procedure is in [the escape hatch](Container-sessions-daily-use.md#the-escape-hatch) |
| `build.sh` refuses | it runs only as a normal user with a user and group id of 1000 or more | run it as your own user |
| The agent says it cannot reach a host | the host is not on the allowlist | `journalctl --user -u 'herdr-webui-*-net.service'` shows `"why":"host"` with the name; add it ([allowlist](Container-sessions-network-and-security.md#the-allowlist)) |
| An agent in a container cannot log in to Claude | the token expired | `claude setup-token`, overwrite the token file, restart the container session |
| Git over ssh hangs in a container | the allowlist entry for the git host has `proto` `tls` (the default) | use `"proto": "ssh"` with explicit `ports` |
| A container is left after something broke | its unit is gone | the app removes such leftovers at its next start; by hand: `podman ps -a`, `podman rm -f <name>` |

### Tests

| Symptom | Cause | Fix |
|---|---|---|
| `dist/web is missing` | the client is not built | `npm run build` |
| Leftover `webui-test-*` sessions after a killed run | the cleanup did not run | stop their units by exact name and delete the sessions; see [Development and testing](Development-and-testing.md) |
| The container tests say they are skipped | no Podman, no image, no cgroup delegation, or no writable `/dev/shm` | the skip line names the reason; a skip is not a pass |
| The proxy unit fails with `Cannot find module` in a test | the checkout copy lies under `/tmp` (the unit has a private `/tmp`) | use a copy under your home |
| A test unit fails with `status=226/NAMESPACE` | the test's home directory is under `/tmp` | use the short layout described in [Development and testing](Development-and-testing.md#container-tests) |

## Good to know

- The journal is the log: `journalctl --user -u herdr-webui -o cat`. A successful session create is a `session_new` line with `"code":"ok"`.
- After you change `config.json`, always restart the service. **Which config did the running service load?** Look at the start of the journal: the
  `listening on <host>:<port>` line and any startup warnings (for example about `cookieSecure`) show what it started with.
- Never paste a token, a cookie or the contents of `token.hash` into a bug report. The journal does not contain them.

Things that are known not to work yet, or were never tested on a real setup, are listed in [Known limits and untested cases](Known-limits-and-untested-cases.md).

## See also

- [Install](Install.md)
- [Configuration reference](Configuration-reference.md)
- [Security model](Security-model.md)
- [Container sessions: setup](Container-sessions-setup.md)
