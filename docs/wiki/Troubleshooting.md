# Troubleshooting

> Find your symptom, see the likely cause, apply the fix. Start with the journal: `journalctl --user -u herdr-webui -f`.

## What it is

Most problems show up in one of three places: the **message the app shows**, the **journal** of the service (every sensitive action is one JSON
line, see [Security model](Security-model.md)), or the **journal of a container's proxy unit**. This page lists symptoms by area. If nothing here
fits, read the journal lines around the time of the problem; they name the event and a fixed reason, never your text.

## How to use it

Jump to your area: [starting the service](#the-service-does-not-start) · [logging in](#logging-in-and-reaching-the-app) ·
[sessions and terminals](#sessions-and-terminals) · [creating sessions](#creating-sessions-from-the-browser) · [usage meters](#usage-meters-and-the-quota-guard) ·
[push](#push-notifications) · [container sessions](#container-sessions) · [tests](#tests).

### The service does not start

| Symptom | Cause | Fix |
|---|---|---|
| `No login token yet. Run once in a terminal: ... init` | no `token.hash` | `node src/server/main.ts init` (prints the token once) |
| `config file ... cannot be read` | no `~/.config/herdr-webui/config.json` | create it; `{}` is enough ([Configuration reference](Configuration-reference.md)) |
| `config file ... is not valid JSON` | a comma or quote is wrong | fix the file |
| `config: unknown key "x"` or `config: port must be ...` | a typo or a wrong value; the message names the key | fix that key |
| `config: host "..." is not a loopback address` | you bound to a LAN address | add `"allowExternalBind": true` and put TLS in front |
| it restarted 5 times, then stays stopped | systemd stops a broken service after 5 starts in 60 s | fix the cause, `systemctl --user reset-failed herdr-webui`, start again |
| it stops when you log out | no lingering | `loginctl enable-linger $USER` |
| it refuses to start because of the token file | `token.hash` or its directory has wrong permissions, another owner, is a link or is corrupt | restore `0600` on the file and `0700` on the directory; for a corrupt file or a link run `node src/server/main.ts rotate`, which replaces it with a new token |
| `deploy/install.sh` stops | `dist/web` or `token.hash` missing, Node older than 22.18, or an odd character in the checkout path (only letters, digits and `._/+-` are allowed) | follow its message |

### Logging in and reaching the app

| Symptom | Cause | Fix |
|---|---|---|
| "Login failed." even with the right token, for up to 10 minutes; the journal has `login_rate_limited` | the login rate limit; behind a proxy it is global ([Security model](Security-model.md#login)) | wait; check the token |
| You are signed out after a restart | login cookies are kept in memory | sign in again |
| You lost the token | only a hash is stored | run `node src/server/main.ts rotate`, restart the service, use the new token |
| The browser shows `{"error":"misdirected"}` | the name you typed is not in `allowedOrigins` or `allowedHosts`, or the proxy rewrote `Host` | add the exact `https://` address; remove `header_up Host` (Caddy) or use `proxy_set_header Host $host;` (nginx); restart |
| Sign in always says "Login failed." with the right token, and the journal has no `login_failed` line | the scheme, host or port in the browser differs from the `allowedOrigins` entry (for example the entry says `http://` and you use `https://`), so the login request is refused before the token is checked | make them match exactly; restart |
| Login seems to work but you land on the login page again | on a plain-`http://` LAN address the browser may not keep a `Secure` cookie (`127.0.0.1` and `localhost` normally do; not verified in every browser) | use HTTPS, or `cookieSecure: false` **for a local test only** |
| The phone cannot reach the page | the proxy is not allowed through the firewall, or `host` is still loopback | see [Install](Install.md#5-use-it-from-a-phone-https) |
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

### Push notifications

| Symptom | Cause | Fix |
|---|---|---|
| The settings row says push is not set up on the server | no `https:` entry in `allowedOrigins` and no `pushSubject` | add an https origin or set `pushSubject`; the journal says `push_unavailable` |
| iPhone: "Add herdr to your Home Screen first, then open it from there" | a Safari tab cannot receive push | add it to the Home Screen and open it from there; iOS 16.4 or newer |
| Push does not work at all | push needs HTTPS | [Install](Install.md#5-use-it-from-a-phone-https) |
| The row shows **Off** after it worked | iOS deleted the subscription | tap **Alerts** again. The app never re-subscribes by itself |
| No alert although a session finished | you were looking at that tab (about the last minute), the wait before alerting (default 2 minutes), snooze, quiet hours, or the session matches `alertIgnoreSessions` | see [Notifications and activity](Notifications-and-activity.md) |
| Alerts stopped after `rotate` and a restart | the push store is tied to the token and was emptied | subscribe again on each device |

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
| "The project's .git/config changed ..." | the git guard found a change | [what the git guard does](Container-sessions-daily-use.md#what-the-git-guard-does) |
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
